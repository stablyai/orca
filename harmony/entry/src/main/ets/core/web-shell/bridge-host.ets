import { HostProfile } from '../model/host';
import { RpcClient } from '../transport/rpc-client';
import { JsonObject, RpcResponse, SendRequestOptions } from '../transport/rpc-types';
import {
  BRIDGE_MAX_MESSAGE_BYTES,
  BRIDGE_MAX_PENDING_REQUESTS,
  BRIDGE_MAX_SUBSCRIPTIONS,
  BRIDGE_PROTOCOL_VERSION,
  RouteGrantPair
} from './route-model';
import {
  buildErrorFrame,
  isValidBridgeId,
  splitBridgeReply,
  utf8ByteLength
} from './bridge-protocol';
import { ScreencastFrame } from '../transport/screencast-codec';
import { encodeBase64 } from '../util/bytes';
import {
  asJsonObject,
  getBoolean,
  getNumber,
  getObject,
  getString,
  getStringArray
} from '../util/json';

export interface BridgeInitRoute {
  pathname: string;
  params?: Record<string, string>;
}

export interface BridgeHostOptions {
  client: RpcClient;
  sessionId: string;
  buildId: string;
  route: BridgeInitRoute;
  host: HostProfile;
  hostStatus?: Object;
  hostStatusComplete: boolean;
  grants: string[];
  pageRoutes: string[];
  pageRouteGrants: RouteGrantPair[];
  readStorage: () => Record<string, string>;
  colorScheme: string;
  uiLocale: string;
  ownsHostArea: boolean;
  post: (json: string) => void;
  onStorageWrite: (key: string, value: string | null) => void;
  onExternalLink: (url: string) => void;
  onDiagnostic?: (message: string) => void;
  serveNativeVerb: (verb: string, params: JsonObject) => Promise<Object>;
}

class PendingBridgeRequest {
  cancelled: boolean = false;
}

class OpenBridgeSubscription {
  id: string;
  method: string;
  seq: number = 0;
  unsubscribe: () => void = () => {
  };
  binaryGranted: boolean = false;

  constructor(id: string, method: string, binaryGranted: boolean) {
    this.id = id;
    this.method = method;
    this.binaryGranted = binaryGranted;
  }
}

export class BridgeHost {
  private readonly options: BridgeHostOptions;
  private closed: boolean = false;
  private serving: boolean = false;
  private initSent: boolean = false;
  private backClaimed: boolean = false;
  private pending: Map<string, PendingBridgeRequest> = new Map();
  private subscriptions: Map<string, OpenBridgeSubscription> = new Map();
  private unsubscribeState: (() => void) | null = null;
  private readonly clientIdentity: string;

  constructor(options: BridgeHostOptions) {
    this.options = options;
    this.clientIdentity = `harmony-${options.host.id}`;
    this.unsubscribeState = options.client.onStateChange(() => {
      if (this.closed || !this.serving || !this.initSent) {
        return;
      }
      const stateFrame: JsonObject = {};
      stateFrame['v'] = BRIDGE_PROTOCOL_VERSION;
      stateFrame['type'] = 'state';
      stateFrame['connection'] = this.connectionSnapshot();
      this.postFrame(stateFrame);
    });
  }

  handlePageMessage(json: string): void {
    if (this.closed) {
      return;
    }
    if (utf8ByteLength(json) > BRIDGE_MAX_MESSAGE_BYTES) {
      this.options.onDiagnostic?.('page frame over cap');
      return;
    }
    let map: JsonObject | null;
    try {
      map = asJsonObject(JSON.parse(json) as Object);
    } catch {
      this.options.onDiagnostic?.('page frame invalid JSON');
      return;
    }
    if (map === null) {
      return;
    }
    const type = getString(map, 'type');
    if (type === 'ready') {
      this.serving = true;
      this.sendInit();
      return;
    }
    if (!this.serving) {
      return;
    }
    if (type === 'request') {
      this.handleRequest(map);
      return;
    }
    if (type === 'subscribe') {
      this.handleSubscribe(map);
      return;
    }
    if (type === 'cancel') {
      this.handleCancel(map);
      return;
    }
    if (type === 'ack') {
      return;
    }
    if (type === 'notify') {
      this.handleNotify(map);
      return;
    }
    if (type === 'close') {
      this.settleAll();
      this.serving = false;
    }
  }

  dispose(): void {
    if (this.closed) {
      return;
    }
    this.settleAll();
    this.closed = true;
    if (this.unsubscribeState !== null) {
      this.unsubscribeState();
      this.unsubscribeState = null;
    }
  }

  isBackClaimed(): boolean {
    return this.backClaimed;
  }

  private settleAll(): void {
    this.pending.clear();
    this.subscriptions.forEach((entry: OpenBridgeSubscription) => {
      try {
        entry.unsubscribe();
      } catch {
        // Best effort.
      }
    });
    this.subscriptions.clear();
  }

  private connectionSnapshot(): JsonObject {
    const connection: JsonObject = {};
    connection['state'] = this.options.client.getState();
    connection['reconnectAttempt'] = 0;
    const lastConnectedAt = this.options.client.getLastConnectedAt();
    connection['lastConnectedAt'] = lastConnectedAt > 0 ? lastConnectedAt : 0;
    connection['lastInboundAt'] = 0;
    connection['generation'] = 0;
    return connection;
  }

  private sendInit(): void {
    const options = this.options;
    const frame: JsonObject = {};
    frame['v'] = BRIDGE_PROTOCOL_VERSION;
    frame['type'] = 'init';
    frame['sessionId'] = options.sessionId;
    frame['buildId'] = options.buildId;
    frame['connection'] = this.connectionSnapshot();

    const rpcGrants: JsonObject = {};
    rpcGrants['maxPendingRequests'] = BRIDGE_MAX_PENDING_REQUESTS;
    rpcGrants['maxSubscriptions'] = BRIDGE_MAX_SUBSCRIPTIONS;
    const grants: JsonObject = {};
    grants['rpc'] = rpcGrants;
    grants['native'] = options.grants;
    frame['grants'] = grants;

    const route: JsonObject = {};
    route['pathname'] = options.route.pathname;
    if (options.route.params !== undefined) {
      const paramKeys = Object.keys(options.route.params);
      if (paramKeys.length > 0) {
        const params: JsonObject = {};
        for (let index = 0; index < paramKeys.length; index++) {
          const key = paramKeys[index];
          params[key] = options.route.params[key];
        }
        route['params'] = params;
      }
    }
    frame['route'] = route;

    frame['pageRoutes'] = options.pageRoutes;
    const pairs: Object[] = [];
    for (let index = 0; index < options.pageRouteGrants.length; index++) {
      const pair = options.pageRouteGrants[index];
      const pairMap: JsonObject = {};
      pairMap['pathname'] = pair.pathname;
      pairMap['grants'] = pair.grants;
      pairs.push(pairMap);
    }
    frame['pageRouteGrants'] = pairs;

    const host: JsonObject = {};
    host['id'] = options.host.id;
    host['name'] = options.host.name;
    host['endpoint'] = options.host.endpoint;
    host['lastConnected'] = options.host.lastConnected;
    frame['host'] = host;

    if (options.hostStatus !== undefined) {
      frame['hostStatus'] = options.hostStatus;
      if (options.hostStatusComplete) {
        frame['hostStatusComplete'] = true;
      }
    }

    const storage: JsonObject = {};
    const storageValues = options.readStorage();
    const storageKeys = Object.keys(storageValues);
    for (let index = 0; index < storageKeys.length; index++) {
      const key = storageKeys[index];
      storage[key] = storageValues[key];
    }
    frame['storage'] = storage;
    frame['colorScheme'] = options.colorScheme;
    frame['uiLocale'] = options.uiLocale;
    frame['ownsHostArea'] = options.ownsHostArea;

    this.initSent = this.postFrame(frame);
  }

  private postFrame(frame: JsonObject): boolean {
    if (this.closed) {
      return false;
    }
    let json: string;
    try {
      json = JSON.stringify(frame);
    } catch {
      return false;
    }
    if (utf8ByteLength(json) > BRIDGE_MAX_MESSAGE_BYTES) {
      this.options.onDiagnostic?.('shell frame over cap');
      return false;
    }
    this.options.post(json);
    return true;
  }

  private sendJsonText(json: string): void {
    if (this.closed || utf8ByteLength(json) > BRIDGE_MAX_MESSAGE_BYTES) {
      return;
    }
    this.options.post(json);
  }

  private sendError(id: string, message: string): void {
    this.sendJsonText(buildErrorFrame(id, message));
  }

  private sendReply(id: string, response: RpcResponse): void {
    let serialized: string;
    try {
      serialized = JSON.stringify(response);
    } catch {
      this.sendError(id, 'reply could not be serialized');
      return;
    }
    const split = splitBridgeReply(id, serialized);
    if (!split.ok) {
      this.sendError(id, `reply refused: ${split.refusal}`);
      return;
    }
    for (let index = 0; index < split.frames.length; index++) {
      this.sendJsonText(split.frames[index]);
    }
  }

  private sendEnd(id: string, reason: string): void {
    const frame: JsonObject = {};
    frame['v'] = BRIDGE_PROTOCOL_VERSION;
    frame['type'] = 'end';
    frame['id'] = id;
    frame['reason'] = reason;
    this.postFrame(frame);
  }

  private settlePending(id: string, record: PendingBridgeRequest): boolean {
    const existing = this.pending.get(id);
    if (existing !== record) {
      return false;
    }
    this.pending.delete(id);
    return !record.cancelled;
  }

  private parseOptions(map: JsonObject): SendRequestOptions {
    const result: SendRequestOptions = { timeoutMs: 30000 };
    const optionsMap = getObject(map, 'options');
    if (optionsMap !== null) {
      const timeoutMs = getNumber(optionsMap, 'timeoutMs');
      if (timeoutMs !== null && timeoutMs > 0) {
        result.timeoutMs = timeoutMs;
      }
      const responseTimeoutMs = getNumber(optionsMap, 'responseTimeoutMs');
      if (timeoutMs === null && responseTimeoutMs !== null && responseTimeoutMs > 0) {
        result.timeoutMs = responseTimeoutMs;
      }
      const failWhenDisconnected = getBoolean(optionsMap, 'failWhenDisconnected');
      if (failWhenDisconnected === true) {
        result.failWhenDisconnected = true;
      }
    }
    const envelope = getObject(map, 'envelope');
    if (envelope !== null) {
      result.envelope = envelope;
    }
    return result;
  }

  private substituteClientIdentity(params: Object | undefined): Object | undefined {
    const map = asJsonObject(params);
    if (map === null) {
      return params;
    }
    const next: JsonObject = {};
    const keys = Object.keys(map);
    let changed = false;
    const fields = ['client', 'mobileClient'];
    for (let index = 0; index < keys.length; index++) {
      const key = keys[index];
      let value = map[key];
      let isIdentityField = false;
      for (let fieldIndex = 0; fieldIndex < fields.length; fieldIndex++) {
        if (fields[fieldIndex] === key) {
          isIdentityField = true;
          break;
        }
      }
      if (isIdentityField) {
        const held = asJsonObject(value);
        if (held !== null && getString(held, 'id') === 'orca-page-client') {
          const copy: JsonObject = {};
          const heldKeys = Object.keys(held);
          for (let heldIndex = 0; heldIndex < heldKeys.length; heldIndex++) {
            const heldKey = heldKeys[heldIndex];
            copy[heldKey] = held[heldKey];
          }
          copy['id'] = this.clientIdentity;
          value = copy;
          changed = true;
        }
      }
      next[key] = value;
    }
    return changed ? next : params;
  }

  private handleRequest(map: JsonObject): void {
    const id = getString(map, 'id');
    const method = getString(map, 'method');
    if (id === null || method === null || !isValidBridgeId(id)) {
      return;
    }
    if (this.pending.has(id) || this.subscriptions.has(id)) {
      this.sendError(id, 'that id is already in flight');
      return;
    }
    const isNative = method.startsWith('native.');
    const cap = isNative ? BRIDGE_MAX_PENDING_REQUESTS : BRIDGE_MAX_PENDING_REQUESTS - 4;
    if (this.pending.size >= cap) {
      this.sendError(id, `over ${cap} requests`);
      return;
    }
    const record = new PendingBridgeRequest();
    this.pending.set(id, record);
    const rawParams = map['params'];

    if (isNative) {
      if (!this.options.grants.some((grant: string) => grant === method)) {
        this.pending.delete(id);
        this.sendError(id, `${method} is not granted on this screen`);
        return;
      }
      const paramsMap = asJsonObject(rawParams) ?? {};
      this.options.serveNativeVerb(method, paramsMap).then(
        (result: Object) => {
          if (!this.settlePending(id, record)) {
            return;
          }
          const response: RpcResponse = { id: id, ok: true, result: result };
          this.sendReply(id, response);
        },
        (error: Object) => {
          if (!this.settlePending(id, record)) {
            return;
          }
          this.sendError(
            id,
            error instanceof Error ? error.message : String(error)
          );
        }
      );
      return;
    }

    let params: Object | undefined;
    try {
      params = this.substituteClientIdentity(rawParams);
    } catch (error) {
      this.pending.delete(id);
      this.sendError(id, error instanceof Error ? error.message : String(error));
      return;
    }
    const options = this.parseOptions(map);
    this.options.client.request(method, params, options).then(
      (response: RpcResponse) => {
        if (!this.settlePending(id, record)) {
          return;
        }
        this.sendReply(id, response);
      },
      (error: Object) => {
        if (!this.settlePending(id, record)) {
          return;
        }
        this.sendError(id, error instanceof Error ? error.message : String(error));
      }
    );
  }

  private handleSubscribe(map: JsonObject): void {
    const id = getString(map, 'id');
    const method = getString(map, 'method');
    if (id === null || method === null || !isValidBridgeId(id)) {
      return;
    }
    if (this.subscriptions.has(id) || this.pending.has(id)) {
      this.sendError(id, 'that id is already in flight');
      return;
    }
    if (this.subscriptions.size >= BRIDGE_MAX_SUBSCRIPTIONS) {
      this.sendError(id, `over ${BRIDGE_MAX_SUBSCRIPTIONS} subscriptions`);
      return;
    }
    const wantsBinary = getBoolean(map, 'wantsBinary') === true;
    const binaryGranted =
      wantsBinary && this.options.grants.some((grant: string) => grant === 'screencastBinary');
    const record = new OpenBridgeSubscription(id, method, binaryGranted);
    this.subscriptions.set(id, record);
    let params: Object | undefined;
    try {
      params = this.substituteClientIdentity(map['params']);
    } catch (error) {
      this.subscriptions.delete(id);
      this.sendError(id, error instanceof Error ? error.message : String(error));
      return;
    }
    const envelope = getObject(map, 'envelope');
    try {
      const unsubscribe = this.options.client.subscribe(
        method,
        params,
        (payload: JsonObject) => {
          this.deliverEvent(id, payload);
        },
        {
          envelope: envelope ?? undefined,
          onBinaryFrame: binaryGranted
            ? (frame: ScreencastFrame) => {
              this.deliverBinary(id, frame);
            }
            : undefined
        }
      );
      if (this.subscriptions.get(id) === record) {
        record.unsubscribe = unsubscribe;
      } else {
        unsubscribe();
      }
    } catch (error) {
      this.subscriptions.delete(id);
      this.sendError(id, error instanceof Error ? error.message : String(error));
    }
  }

  private deliverEvent(id: string, payload: JsonObject): void {
    const record = this.subscriptions.get(id);
    if (record === undefined) {
      return;
    }
    record.seq += 1;
    const frame: JsonObject = {};
    frame['v'] = BRIDGE_PROTOCOL_VERSION;
    frame['type'] = 'event';
    frame['id'] = id;
    frame['seq'] = record.seq;
    frame['payload'] = payload;
    if (!this.postFrame(frame)) {
      this.cancelSubscription(id, 'overflow');
    }
  }

  private deliverBinary(id: string, frame: ScreencastFrame): void {
    const record = this.subscriptions.get(id);
    if (record === undefined || !record.binaryGranted) {
      return;
    }
    record.seq += 1;
    const binary: JsonObject = {};
    binary['b64'] = encodeBase64(frame.image);
    binary['format'] = frame.format;
    binary['frameSeq'] = frame.seq;
    binary['metadata'] = frame.metadata;
    const event: JsonObject = {};
    event['v'] = BRIDGE_PROTOCOL_VERSION;
    event['type'] = 'event';
    event['id'] = id;
    event['seq'] = record.seq;
    event['binary'] = binary;
    if (!this.postFrame(event)) {
      this.cancelSubscription(id, 'overflow');
    }
  }

  private cancelSubscription(id: string, reason: string): void {
    const record = this.subscriptions.get(id);
    if (record === undefined) {
      return;
    }
    this.subscriptions.delete(id);
    try {
      record.unsubscribe();
    } catch {
      // Ignore unsubscribe failure.
    }
    this.sendEnd(id, reason);
  }

  private handleCancel(map: JsonObject): void {
    const id = getString(map, 'id');
    const target = getString(map, 'target');
    if (id === null) {
      return;
    }
    if (target === 'subscription') {
      this.cancelSubscription(id, 'unsubscribed');
      return;
    }
    const pending = this.pending.get(id);
    if (pending !== undefined) {
      pending.cancelled = true;
    }
  }

  private handleNotify(map: JsonObject): void {
    const name = getString(map, 'name');
    if (name === null) {
      return;
    }
    if (name === 'storage') {
      const key = getString(map, 'key');
      if (key === null || key.length === 0 || key.length > 256) {
        return;
      }
      const rawValue = map['value'];
      let value: string | null = null;
      if (rawValue !== undefined && rawValue !== null) {
        if (typeof rawValue !== 'string') {
          return;
        }
        value = rawValue as string;
        if (value.length > 16 * 1024) {
          return;
        }
      }
      this.options.onStorageWrite(key, value);
      return;
    }
    if (name === 'externalLink') {
      const url = getString(map, 'url');
      if (url !== null) {
        this.options.onExternalLink(url);
      }
      return;
    }
    if (name === 'back-claim') {
      this.backClaimed = getBoolean(map, 'claimed') === true;
      return;
    }
    if (name === 'fault') {
      const message = getString(map, 'message');
      this.options.onDiagnostic?.(`page fault: ${message ?? 'unknown'}`);
      return;
    }
    if (name === 'pagePainted') {
      return;
    }
    if (name === 'haptics.trigger') {
      return;
    }
    if (name === 'native.haptics.trigger') {
      return;
    }
    if (name === 'navigate') {
      return;
    }
    if (name === 'navigate-back') {
      return;
    }
    if (name === 'foreground') {
      return;
    }
    if (name === 'liveness-probe') {
      return;
    }
    if (name === 'terminalViewport') {
      return;
    }
    if (name === 'routeParamClear') {
      return;
    }
    if (name === 'swapSafe') {
      return;
    }
    if (name === 'backClaim') {
      return;
    }
  }
}
