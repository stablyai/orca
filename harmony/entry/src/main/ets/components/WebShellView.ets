import { webview, WebNetErrorList } from '@kit.ArkWeb';
import { BusinessError } from '@kit.BasicServicesKit';
import { Want } from '@kit.AbilityKit';
import { HostManager } from '../core/app/host-manager';
import { AppContext } from '../core/app/app-context';
import { HostProfile, MOBILE_PROTOCOL_VERSION, MIN_COMPATIBLE_DESKTOP_VERSION } from '../core/model/host';
import { loadSettings } from '../core/storage/settings-store';
import { resolveColorScheme, resolveUiLocale } from '../core/app/ui-prefs';
import { readHostStatus } from '../core/app/pairing-service';
import { RpcClient } from '../core/transport/rpc-client';
import { JsonObject, RpcResponse } from '../core/transport/rpc-types';
import {
  BundleInstallResult,
  fetchAndStoreBundle,
  GenerationStore,
  hostHasBundleCapability,
  MOBILE_WEB_BUNDLE_SCHEMA_VERSION
} from '../core/web-shell/bundle-store';
import {
  BRIDGE_SHELL_GRANTS,
  RouteGrantPair,
  routeViewFor,
  RouteView
} from '../core/web-shell/route-model';
import { BridgeHost, BridgeInitRoute } from '../core/web-shell/bridge-host';
import {
  MOBILE_WEB_BOOTSTRAP_SCRIPT,
  MOBILE_WEB_BRIDGE_OBJECT,
  MOBILE_WEB_MAX_URL_LENGTH,
  MOBILE_WEB_NATIVE_OBJECT,
  MOBILE_WEB_PORT_MESSAGE,
  MOBILE_WEB_SCHEME,
  MOBILE_WEB_SHELL_CSP
} from '../core/web-shell/web-constants';
import { NativeVerbHost } from '../core/web-shell/native-verbs';
import { toHex, utf8Decode, utf8Encode } from '../core/util/bytes';
import { randomBytes } from '../core/crypto/crypto';

class ShellNativeBridge {
  private handler: () => void = () => {
  };

  setHandler(handler: () => void): void {
    this.handler = handler;
  }

  requestPort(): void {
    setTimeout(() => {
      this.handler();
    }, 0);
  }
}

const PAGE_STORAGE_KEY_PREFIX = 'page.storage.';

function loadPageStorage(hostId: string): Record<string, string> {
  const storage: Record<string, string> = {};
  const prefs = AppContext.prefs();
  if (prefs === null) {
    return storage;
  }
  let raw = '';
  try {
    const value = prefs.getSync(PAGE_STORAGE_KEY_PREFIX + hostId, '{}');
    if (typeof value === 'string') {
      raw = value;
    }
  } catch {
    return storage;
  }
  if (raw.length === 0) {
    return storage;
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, string>;
    const keys = Object.keys(parsed);
    const limit = Math.min(keys.length, 32);
    for (let index = 0; index < limit; index++) {
      const key = keys[index];
      const value = parsed[key];
      if (typeof value === 'string' && key.length > 0 && key.length <= 256 && value.length <= 16 * 1024) {
        storage[key] = value;
      }
    }
  } catch {
    return storage;
  }
  return storage;
}

function savePageStorage(hostId: string, storage: Record<string, string>): void {
  const prefs = AppContext.prefs();
  if (prefs === null) {
    return;
  }
  try {
    prefs.putSync(PAGE_STORAGE_KEY_PREFIX + hostId, JSON.stringify(storage));
    prefs.flushSync();
  } catch (error) {
    console.info('[orca] failed to save page storage: ' + String(error));
  }
}

@Component
export struct WebShellView {
  @Prop host: HostProfile = {
    id: '',
    name: '',
    endpoint: '',
    publicKeyB64: '',
    lastConnected: 0,
    createdAt: 0
  };

  @State phase: string = 'loading';
  @State statusText: string = '正在连接桌面端…';
  @State progressText: string = '';
  @State errorText: string = '';

  private client: RpcClient | null = null;
  private generationStore: GenerationStore | null = null;
  private bridge: BridgeHost | null = null;
  private nativeHost: NativeVerbHost | null = null;
  private controller: webview.WebviewController = new webview.WebviewController();
  private schemeHandler: webview.WebSchemeHandler = new webview.WebSchemeHandler();
  private ports: webview.WebMessagePort[] = [];
  private portReady: boolean = false;
  private outgoingQueue: string[] = [];
  private disposed: boolean = false;
  private origin: string = '';
  private sessionId: string = '';
  private pageRoutes: string[] = [];
  private pageRouteGrants: RouteGrantPair[] = [];
  private storage: Record<string, string> = {};
  private hostStatusResult: Object | undefined = undefined;
  private schemeHandlerInstalled: boolean = false;
  private webAttached: boolean = false;
  private loadRequested: boolean = false;
  private nativeBridge: ShellNativeBridge = new ShellNativeBridge();

  aboutToAppear(): void {
    this.nativeBridge.setHandler(() => {
      this.onRequestPort();
    });
    this.storage = loadPageStorage(this.host.id);
    void this.prepare();
  }

  aboutToDisappear(): void {
    this.disposed = true;
    this.cleanup();
  }

  private cleanup(): void {
    if (this.bridge !== null) {
      this.bridge.dispose();
      this.bridge = null;
    }
    if (this.nativeHost !== null) {
      this.nativeHost.dispose();
      this.nativeHost = null;
    }
    this.closePorts();
    this.outgoingQueue = [];
  }

  private closePorts(): void {
    for (let index = 0; index < this.ports.length; index++) {
      try {
        this.ports[index].close();
      } catch {
        // Ignore close errors.
      }
    }
    this.ports = [];
    this.portReady = false;
  }

  private fail(message: string): void {
    if (this.disposed) {
      return;
    }
    this.cleanup();
    this.phase = 'error';
    this.errorText = message;
    this.statusText = '';
    console.info('[orca-web-shell] ' + message);
  }

  private retry(): void {
    if (this.disposed) {
      return;
    }
    this.cleanup();
    this.schemeHandlerInstalled = false;
    this.webAttached = false;
    this.loadRequested = false;
    this.phase = 'loading';
    this.errorText = '';
    this.progressText = '';
    this.statusText = '正在重新连接桌面端…';
    void this.prepare();
  }

  private async prepare(): Promise<void> {
    const host = this.host;
    this.statusText = '正在连接桌面端…';
    const client = HostManager.ensureClient(host);
    if (client === null) {
      this.fail('缺少此电脑的设备凭据，请移除后重新配对。');
      return;
    }
    this.client = client;
    client.connect();

    let statusReply: RpcResponse;
    try {
      statusReply = await client.request('status.get', undefined, { timeoutMs: 15000 });
    } catch (error) {
      this.fail('无法连接桌面端：' + (error instanceof Error ? error.message : String(error)));
      return;
    }
    if (this.disposed) {
      return;
    }
    if (!statusReply.ok) {
      const detail =
        statusReply.error !== undefined
          ? `${statusReply.error.code}: ${statusReply.error.message}`
          : '未知错误';
      this.fail('无法读取桌面端状态：' + detail);
      return;
    }
    const status = readHostStatus(statusReply.result);
    if (status === null) {
      this.fail('桌面端返回了无法识别的状态信息。');
      return;
    }
    if (status.protocolVersion < MIN_COMPATIBLE_DESKTOP_VERSION) {
      this.fail(`桌面端协议版本过旧（${status.protocolVersion}），请更新桌面端 Orca。`);
      return;
    }
    if (MOBILE_PROTOCOL_VERSION < status.minCompatibleMobileVersion) {
      this.fail('此桌面端需要更新版本的 Orca Harmony 应用。');
      return;
    }
    if (!hostHasBundleCapability(status.capabilities)) {
      this.fail('桌面端尚未提供移动 Web 界面（需要更新桌面端 Orca）。');
      return;
    }
    this.hostStatusResult = statusReply.result;

    this.statusText = '正在获取宿主界面清单…';
    let install: BundleInstallResult;
    try {
      install = await fetchAndStoreBundle(client, host.id, (progress) => {
        if (!this.disposed) {
          this.progressText = `正在下载宿主界面 ${progress.completedAssets}/${progress.totalAssets}`;
        }
      });
    } catch (error) {
      this.fail('无法下载宿主界面：' + (error instanceof Error ? error.message : String(error)));
      return;
    }
    if (this.disposed) {
      return;
    }
    const manifest = install.manifest;
    if (manifest.schemaVersion !== MOBILE_WEB_BUNDLE_SCHEMA_VERSION) {
      this.fail('宿主界面版本与此应用不兼容，请更新 Orca Harmony。');
      return;
    }
    if (manifest.pageVersion < 1) {
      this.fail('宿主界面版本过旧，请更新桌面端 Orca。');
      return;
    }
    if (status.protocolVersion < manifest.minCompatibleRuntimeProtocolVersion) {
      this.fail('桌面端与宿主界面协议不兼容，请更新桌面端 Orca。');
      return;
    }
    if (manifest.runtimeProtocolVersion < status.minCompatibleMobileVersion) {
      this.fail('宿主界面需要更新版本的 Orca Harmony 应用。');
      return;
    }

    const routePathname = `/h/${host.id}`;
    const routeView: RouteView | null = routeViewFor(routePathname, manifest.routes);
    if (routeView === null) {
      this.fail('当前版本的 Orca Harmony 尚未支持此宿主页面所需的能力。');
      return;
    }

    const sessionId = toHex(randomBytes(16));
    this.sessionId = sessionId;
    this.origin = `${MOBILE_WEB_SCHEME}://${sessionId}`;
    this.generationStore = new GenerationStore(install.generationDir, manifest, install.manifestJson);
    this.pageRoutes = routeView.pageRoutes;
    this.pageRouteGrants = routeView.pageRouteGrants;
    const grants: string[] = [];
    for (let index = 0; index < BRIDGE_SHELL_GRANTS.length; index++) {
      grants.push(BRIDGE_SHELL_GRANTS[index]);
    }
    for (let index = 0; index < routeView.routeGrants.length; index++) {
      const grant = routeView.routeGrants[index];
      if (!grants.some((item: string) => item === grant)) {
        grants.push(grant);
      }
    }

    const settings = loadSettings();
    const route: BridgeInitRoute = { pathname: routePathname };
    const nativeHost = new NativeVerbHost({
      readStorage: (key: string) => {
        const value = this.storage[key];
        return typeof value === 'string' ? value : null;
      }
    });
    this.nativeHost = nativeHost;
    this.bridge = new BridgeHost({
      client: client,
      sessionId: sessionId,
      buildId: manifest.buildId,
      route: route,
      host: host,
      hostStatus: this.hostStatusResult,
      hostStatusComplete: this.hostStatusResult !== undefined,
      grants: grants,
      pageRoutes: this.pageRoutes,
      pageRouteGrants: this.pageRouteGrants,
      readStorage: () => {
        return this.storage;
      },
      colorScheme: resolveColorScheme(settings.appearance),
      uiLocale: resolveUiLocale(settings.uiLanguage),
      ownsHostArea: routeView.ownsHostArea,
      post: (json: string) => {
        this.postToPage(json);
      },
      onStorageWrite: (key: string, value: string | null) => {
        const next: Record<string, string> = {};
        const keys = Object.keys(this.storage);
        for (let index = 0; index < keys.length; index++) {
          const existingKey = keys[index];
          if (existingKey !== key) {
            next[existingKey] = this.storage[existingKey];
          }
        }
        if (value === null) {
          // Removed by rebuilding the record above.
        } else {
          next[key] = value;
        }
        this.storage = next;
        savePageStorage(host.id, this.storage);
      },
      onExternalLink: (url: string) => {
        this.openExternal(url);
      },
      onDiagnostic: (message: string) => {
        console.info('[orca-web-shell] ' + message);
      },
      serveNativeVerb: (verb: string, params: JsonObject) => {
        return nativeHost.serve(verb, params);
      }
    });

    this.statusText = '正在加载宿主界面…';
    this.phase = 'ready';
  }

  private openExternal(url: string): void {
    const context = AppContext.uiContext();
    if (context === null) {
      return;
    }
    try {
      const want: Want = {
        action: 'ohos.want.action.viewData',
        uri: url
      };
      context.startAbility(want).catch((error: BusinessError) => {
        console.info('[orca-web-shell] open external failed: ' + String(error));
      });
    } catch (error) {
      console.info('[orca-web-shell] open external failed: ' + String(error));
    }
  }

  private onRequestPort(): void {
    if (this.disposed || !this.webAttached || this.portReady) {
      return;
    }
    try {
      const ports = this.controller.createWebMessagePorts(false);
      if (ports.length < 2) {
        console.info('[orca-web-shell] createWebMessagePorts returned no pair');
        return;
      }
      this.ports = ports;
      this.ports[1].onMessageEvent((result: webview.WebMessage) => {
        if (typeof result === 'string') {
          this.onPageMessage(result);
        }
      });
      this.controller.postMessage(MOBILE_WEB_PORT_MESSAGE, [this.ports[0]], '*');
      this.portReady = true;
      const queued = this.outgoingQueue;
      this.outgoingQueue = [];
      for (let index = 0; index < queued.length; index++) {
        this.postToPage(queued[index]);
      }
    } catch (error) {
      console.info('[orca-web-shell] port setup failed: ' + String(error));
    }
  }

  private postToPage(json: string): void {
    if (this.disposed) {
      return;
    }
    if (!this.portReady || this.ports.length < 2) {
      if (this.outgoingQueue.length < 256) {
        this.outgoingQueue.push(json);
      }
      return;
    }
    try {
      this.ports[1].postMessageEvent(json);
    } catch (error) {
      console.info('[orca-web-shell] post to page failed: ' + String(error));
    }
  }

  private onPageMessage(json: string): void {
    if (this.bridge !== null) {
      this.bridge.handlePageMessage(json);
    }
  }

  private proxyPermission(): string {
    const origin = `{"scheme":"${MOBILE_WEB_SCHEME}","host":"${this.sessionId}","port":"","path":""}`;
    return (
      '{"javascriptProxyPermission":{"urlPermissionList":[' +
      origin +
      '],"methodList":[{"methodName":"requestPort","urlPermissionList":[' +
      origin +
      ']}]}}'
    );
  }

  private installSchemeHandler(): void {
    if (this.schemeHandlerInstalled) {
      return;
    }
    this.schemeHandler.onRequestStart((request: webview.WebSchemeHandlerRequest,
      resourceHandler: webview.WebResourceHandler) => {
      return this.handleSchemeRequest(request, resourceHandler);
    });
    this.schemeHandler.onRequestStop((request: webview.WebSchemeHandlerRequest) => {
    });
    this.controller.setWebSchemeHandler(MOBILE_WEB_SCHEME, this.schemeHandler);
    this.schemeHandlerInstalled = true;
  }

  private respondText(
    resourceHandler: webview.WebResourceHandler,
    status: number,
    statusText: string,
    body: string
  ): void {
    const response = new webview.WebSchemeHandlerResponse();
    response.setNetErrorCode(WebNetErrorList.NET_OK);
    response.setStatus(status);
    response.setStatusText(statusText);
    response.setMimeType('text/plain');
    response.setEncoding('utf-8');
    try {
      response.setHeaderByName('Cache-Control', 'no-store', true);
    } catch {
      // Ignore header failures.
    }
    const bytes = utf8Encode(body);
    const buffer = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(buffer).set(bytes);
    resourceHandler.didReceiveResponse(response);
    if (bytes.byteLength > 0) {
      resourceHandler.didReceiveResponseBody(buffer);
    }
    resourceHandler.didFinish();
  }

  private respondAsset(
    resourceHandler: webview.WebResourceHandler,
    bytes: Uint8Array,
    contentType: string
  ): void {
    const response = new webview.WebSchemeHandlerResponse();
    response.setNetErrorCode(WebNetErrorList.NET_OK);
    response.setStatus(200);
    response.setStatusText('OK');
    const semiIndex = contentType.indexOf(';');
    const mime = semiIndex >= 0 ? contentType.slice(0, semiIndex).trim() : contentType;
    response.setMimeType(mime);
    if (
      mime.startsWith('text/') ||
      mime.includes('javascript') ||
      mime.includes('json') ||
      mime.includes('svg') ||
      mime.includes('xml')
    ) {
      response.setEncoding('utf-8');
    }
    response.setHeaderByName('Content-Security-Policy', MOBILE_WEB_SHELL_CSP, true);
    response.setHeaderByName('Cache-Control', 'no-store', true);
    response.setHeaderByName('Referrer-Policy', 'no-referrer', true);
    response.setHeaderByName('X-Content-Type-Options', 'nosniff', true);
    const buffer = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(buffer).set(bytes);
    resourceHandler.didReceiveResponse(response);
    if (bytes.byteLength > 0) {
      resourceHandler.didReceiveResponseBody(buffer);
    }
    resourceHandler.didFinish();
  }

  private injectBootstrapIntoHtml(html: string): string {
    const tag = '<script src="/orca-bootstrap.js"></script>';
    if (html.includes(tag)) {
      return html;
    }
    const lower = html.slice(0, 32).toLowerCase();
    const doctypeIndex = lower.indexOf('<!doctype');
    if (doctypeIndex >= 0) {
      const closeIndex = html.indexOf('>', doctypeIndex);
      if (closeIndex >= 0) {
        return html.slice(0, closeIndex + 1) + tag + html.slice(closeIndex + 1);
      }
    }
    return tag + html;
  }

  private handleSchemeRequest(
    request: webview.WebSchemeHandlerRequest,
    resourceHandler: webview.WebResourceHandler
  ): boolean {
    const url = request.getRequestUrl();
    if (url.length > MOBILE_WEB_MAX_URL_LENGTH) {
      this.respondText(resourceHandler, 414, 'URI Too Long', 'too long');
      return true;
    }
    const prefix = `${MOBILE_WEB_SCHEME}://`;
    if (!url.startsWith(prefix)) {
      return false;
    }
    const rest = url.slice(prefix.length);
    const slashIndex = rest.indexOf('/');
    const hostPart = slashIndex >= 0 ? rest.slice(0, slashIndex) : rest;
    const rawPath = slashIndex >= 0 ? rest.slice(slashIndex) : '/';
    if (hostPart !== this.sessionId) {
      this.respondText(resourceHandler, 404, 'Not Found', 'unknown origin');
      return true;
    }
    if (request.getRequestMethod() !== 'GET') {
      this.respondText(resourceHandler, 405, 'Method Not Allowed', 'method not allowed');
      return true;
    }
    if (
      rawPath.includes('?') ||
      rawPath.includes('#') ||
      rawPath.includes('%') ||
      rawPath.includes('\\') ||
      rawPath.includes('..') ||
      rawPath.length === 0 ||
      !rawPath.startsWith('/')
    ) {
      this.respondText(resourceHandler, 404, 'Not Found', 'not found');
      return true;
    }
    const store = this.generationStore;
    if (store === null) {
      this.respondText(resourceHandler, 404, 'Not Found', 'not found');
      return true;
    }
    if (rawPath === '/orca-bootstrap.js') {
      try {
        this.respondAsset(
          resourceHandler,
          utf8Encode(MOBILE_WEB_BOOTSTRAP_SCRIPT),
          'text/javascript; charset=utf-8'
        );
      } catch (error) {
        console.info('[orca-web-shell] bootstrap response failed: ' + String(error));
      }
      return true;
    }
    const served = store.servePath(rawPath);
    if (served === null) {
      this.respondText(resourceHandler, 404, 'Not Found', 'not found');
      return true;
    }
    try {
      let bytes = served.bytes;
      if (rawPath === '/' || rawPath === '/index.html') {
        const html = this.injectBootstrapIntoHtml(utf8Decode(bytes));
        bytes = utf8Encode(html);
      }
      this.respondAsset(resourceHandler, bytes, served.contentType);
    } catch (error) {
      console.info('[orca-web-shell] scheme response failed: ' + String(error));
      try {
        resourceHandler.didFail(WebNetErrorList.ERR_FAILED);
      } catch {
        // Ignore.
      }
    }
    return true;
  }

  private isOwnUrl(url: string): boolean {
    if (url === 'about:blank') {
      return true;
    }
    if (url === this.origin || url.startsWith(this.origin + '/')) {
      return true;
    }
    return false;
  }

  private shouldOpenExternally(url: string): boolean {
    return (
      url.startsWith('http://') ||
      url.startsWith('https://') ||
      url.startsWith('mailto:')
    );
  }

  private requestOwnLoad(): void {
    if (this.disposed || this.loadRequested || this.origin.length === 0) {
      return;
    }
    this.loadRequested = true;
    try {
      this.controller.loadUrl(`${this.origin}/`);
    } catch (error) {
      this.fail('无法加载宿主页面：' + String(error));
    }
  }

  build() {
    Column() {
      if (this.phase === 'ready') {
        Web({ src: 'about:blank', controller: this.controller })
          .width('100%')
          .height('100%')
          .javaScriptAccess(true)
          .domStorageAccess(false)
          .databaseAccess(false)
          .fileAccess(false)
          .geolocationAccess(false)
          .mixedMode(MixedMode.None)
          .zoomAccess(false)
          .multiWindowAccess(false)
          .allowWindowOpenMethod(false)
          .cacheMode(CacheMode.Online)
          .javaScriptProxy({
            object: this.nativeBridge,
            name: MOBILE_WEB_NATIVE_OBJECT,
            methodList: ['requestPort'],
            controller: this.controller,
            permission: this.proxyPermission()
          })
          .onControllerAttached(() => {
            this.webAttached = true;
            try {
              this.installSchemeHandler();
              setTimeout(() => {
                this.requestOwnLoad();
              }, 100);
            } catch (error) {
              this.fail('无法初始化宿主页面容器：' + String(error));
            }
          })
          .onLoadIntercept((event) => {
            const url = event.data.getRequestUrl();
            if (this.isOwnUrl(url)) {
              return false;
            }
            if (event.data.isMainFrame() && event.data.isRequestGesture() && this.shouldOpenExternally(url)) {
              this.openExternal(url);
            }
            return true;
          })
          .onPageEnd((event) => {
            if (!this.isOwnUrl(event.url)) {
              this.requestOwnLoad();
            }
          })
          .onErrorReceive((event) => {
            console.info(
              '[orca-web-shell] load error: ' +
              event.error.getErrorCode() +
              ' ' +
              event.error.getErrorInfo() +
              ' for ' +
              event.request.getRequestUrl()
            );
          })
          .onRenderExited((event) => {
            console.info('[orca-web-shell] renderer exited');
            if (!this.disposed) {
              this.fail('宿主页面渲染进程已退出，请点击重试。');
            }
          })
      } else if (this.phase === 'loading') {
        Column({ space: 16 }) {
          LoadingProgress()
            .width(40)
            .height(40)
            .color($r('app.color.accent_blue'))
          Text(this.statusText)
            .fontSize(15)
            .fontColor($r('app.color.text_primary'))
          if (this.progressText.length > 0) {
            Text(this.progressText)
              .fontSize(13)
              .fontColor($r('app.color.text_secondary'))
          }
        }
        .width('100%')
        .height('100%')
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
      } else {
        Column({ space: 14 }) {
          Text('无法打开宿主界面')
            .fontSize(20)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary'))
          Text(this.errorText)
            .fontSize(14)
            .fontColor($r('app.color.text_secondary'))
            .lineHeight(22)
            .constraintSize({ maxWidth: 640 })
          Button('重试')
            .fontSize(15)
            .height(42)
            .backgroundColor($r('app.color.accent_blue'))
            .fontColor($r('app.color.on_accent'))
            .onClick(() => {
              this.retry();
            })
        }
        .width('100%')
        .height('100%')
        .padding(32)
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.bg_base'))
  }
}
