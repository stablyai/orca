import { utf8Decode } from '../util/bytes';
import { E2EEAuthReplyKind, E2EEV2ClientSession } from '../crypto/e2ee';
import { WsConnection } from './ws';
import {
  ConnectionState,
  JsonObject,
  RpcResponse,
  SendRequestOptions,
  StateListener,
  StreamListener
} from './rpc-types';
import {
  decodeTerminalJson,
  decodeTerminalStreamFrame,
  decodeTerminalText,
  TerminalSnapshot,
  TerminalStreamFrame,
  TerminalStreamOpcodeError,
  TerminalStreamOpcodeMetadata,
  TerminalStreamOpcodeOutput,
  TerminalStreamOpcodeOutputSpan,
  TerminalStreamOpcodeResized,
  TerminalStreamOpcodeSnapshotChunk,
  TerminalStreamOpcodeSnapshotEnd,
  TerminalStreamOpcodeSnapshotStart
} from './terminal-codec';
import { decodeScreencastFrame, ScreencastFrame } from './screencast-codec';

const RECONNECT_DELAYS_MS: number[] = [500, 1000, 2000, 4000, 8000, 15000];
const HANDSHAKE_TIMEOUT_MS = 15000;
const REQUEST_TIMEOUT_MS = 30000;
const MAX_DECRYPT_FAILURES = 5;

export const MOBILE_CLIENT_CAPABILITIES: string[] = [
  'agent-session.background-task-stop.v1',
  'agent-session.background-task-row-stop.v1',
  'google.triggers.v1',
  'agent-session.background-task-child-views.v1',
  'agent-session.turn-item.v1',
  'session-tabs.close-intent.v1',
  'session-tabs.authoritative-inventory.v1',
  'agent-session.session-boundary.v1',
  'skills.install-result.v2',
  'worktree.github-pr-suppression.v1',
  'worktree.visibility-defaults.v1',
  'worktree.visibility-source-defaults.v1',
  'automation.owner-fencing.v1',
  'repo.search-qualified-refs.v1',
  'repo.search-canonical-refs.v1',
  'terminal.quick-commands.long-prompts.v1',
  'terminal.quick-commands.large-lists.v1',
  'bots.item-waiting.v1',
  'bots.persistent-needs-you.v1',
  'items.wait-ended.v1',
  'bots.item-reassign.v1',
  'bots.chat-tree-connector-origins.v1',
  'agent-session.commands-on-request.v1',
  'agent-session.coherent-model-catalog.v1',
  'agent-session.structured.v1',
  'agent-session.current-requests.v1',
  'agent-session.pending-send-result.v1',
  'agent-session.structured.hold.v1',
  'agent-session.structured.claude.v1',
  'agent-session.structured.registered-agents.v1',
  'agent-session.structured.pi-dialogs.v1',
  'agent-session.options.optional-model.v1',
  'session-tabs.split-group-placement.v1',
  'agent.launch.v2',
  'agent.launch.unstarted-tab.v1',
  'agent.launch.tab-closed.v1',
  'agent-status.restored-unconfirmed.v1',
  'agentSession.create.message.v1',
  'agent-session.queued-image-cards.v1',
  'terminal.host-pane-respawn.v1',
  'mobile.relay-host-rows-changed-event.v1',
  'aiVault.chat-rows.v1',
  'agent-cli-update.finish-event.v1'
];

interface PendingRequestEntry {
  resolve: (response: RpcResponse) => void;
  reject: (error: Error) => void;
  timer: number;
}

interface ConnectWaiter {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: number;
}

export interface SubscribeOptions {
  envelope?: JsonObject;
  onBinaryFrame?: (frame: ScreencastFrame) => void;
}

class SubscriptionEntry {
  readonly id: string;
  readonly method: string;
  params: Object | undefined;
  envelope: JsonObject | undefined;
  listener: StreamListener;
  onBinaryFrame: ((frame: ScreencastFrame) => void) | undefined;
  sent: boolean = false;
  cancelled: boolean = false;
  subscriptionId: string | null = null;

  constructor(
    id: string,
    method: string,
    params: Object | undefined,
    envelope: JsonObject | undefined,
    listener: StreamListener,
    onBinaryFrame: ((frame: ScreencastFrame) => void) | undefined
  ) {
    this.id = id;
    this.method = method;
    this.params = params;
    this.envelope = envelope;
    this.listener = listener;
    this.onBinaryFrame = onBinaryFrame;
  }
}

type HandshakePhase = 'idle' | 'awaiting-ready' | 'awaiting-auth' | 'connected' | 'failed';

export class RpcClient {
  readonly hostId: string;
  readonly endpoint: string;
  private deviceToken: string;
  private hostPublicKeyB64: string;

  private state: ConnectionState = 'disconnected';
  private phase: HandshakePhase = 'idle';
  private ws: WsConnection | null = null;
  private session: E2EEV2ClientSession | null = null;
  private generation: number = 0;
  private intentionalClose: boolean = false;
  private authFailed: boolean = false;
  private reconnectAttempt: number = 0;
  private reconnectTimer: number = -1;
  private handshakeTimer: number = -1;
  private decryptFailures: number = 0;

  private pending: Map<string, PendingRequestEntry> = new Map();
  private subscriptions: Map<string, SubscriptionEntry> = new Map();
  private terminalStreams: Map<number, string> = new Map();
  private terminalSnapshots: Map<number, TerminalSnapshot> = new Map();
  private activeScreencastId: string | null = null;
  private connectWaiters: ConnectWaiter[] = [];
  private stateListeners: StateListener[] = [];
  private requestCounter: number = 0;
  private lastConnectedAt: number = 0;

  lastError: string = '';
  private clientCapabilities: string[];

  constructor(
    hostId: string,
    endpoint: string,
    deviceToken: string,
    hostPublicKeyB64: string,
    capabilities?: string[]
  ) {
    this.hostId = hostId;
    this.endpoint = endpoint;
    this.deviceToken = deviceToken;
    this.hostPublicKeyB64 = hostPublicKeyB64;
    this.clientCapabilities = capabilities ?? MOBILE_CLIENT_CAPABILITIES;
  }

  getState(): ConnectionState {
    return this.state;
  }

  getLastConnectedAt(): number {
    return this.lastConnectedAt;
  }

  onStateChange(listener: StateListener): () => void {
    this.stateListeners.push(listener);
    return () => {
      const index = this.stateListeners.indexOf(listener);
      if (index >= 0) {
        this.stateListeners.splice(index, 1);
      }
    };
  }

  private setState(next: ConnectionState): void {
    if (this.state === next) {
      return;
    }
    this.state = next;
    const listeners = this.stateListeners.slice();
    for (let index = 0; index < listeners.length; index++) {
      try {
        listeners[index](next);
      } catch (error) {
        console.info('[orca-rpc] state listener failed: ' + String(error));
      }
    }
  }

  connect(): void {
    this.intentionalClose = false;
    this.authFailed = false;
    if (this.state === 'connecting' || this.state === 'handshaking' || this.state === 'connected') {
      return;
    }
    this.clearReconnectTimer();
    this.reconnectAttempt = 0;
    this.openConnection();
  }

  close(): void {
    this.intentionalClose = true;
    this.generation += 1;
    this.clearReconnectTimer();
    this.clearHandshakeTimer();
    this.phase = 'idle';
    const ws = this.ws;
    this.ws = null;
    if (ws !== null) {
      ws.close();
    }
    this.session = null;
    this.failAllPending('Client closed');
    this.rejectWaiters(new Error('Client closed'));
    this.subscriptions.forEach((entry: SubscriptionEntry) => {
      entry.cancelled = true;
    });
    this.subscriptions.clear();
    this.terminalStreams.clear();
    this.terminalSnapshots.clear();
    this.activeScreencastId = null;
    this.setState('disconnected');
  }

  private openConnection(): void {
    if (this.intentionalClose) {
      return;
    }
    this.clearReconnectTimer();
    this.clearHandshakeTimer();
    this.generation += 1;
    const generation = this.generation;
    this.decryptFailures = 0;
    this.phase = 'awaiting-ready';
    this.setState(this.reconnectAttempt > 0 ? 'reconnecting' : 'connecting');

    let session: E2EEV2ClientSession;
    try {
      session = E2EEV2ClientSession.create(this.hostPublicKeyB64, 'direct');
    } catch (error) {
      this.lastError = 'Invalid host key: ' + (error instanceof Error ? error.message : String(error));
      this.phase = 'failed';
      this.authFailed = true;
      this.setState('auth-failed');
      return;
    }
    this.session = session;

    const ws = new WsConnection({
      onOpen: () => {
        if (generation !== this.generation || this.session !== session) {
          return;
        }
        this.setState('handshaking');
        ws.sendText(session.helloText);
        this.armHandshakeTimer(generation);
      },
      onMessage: (data: string | ArrayBuffer) => {
        if (generation !== this.generation) {
          return;
        }
        this.handleSocketMessage(data, generation);
      },
      onClose: (code: number, reason: string) => {
        if (generation !== this.generation) {
          return;
        }
        this.handleSocketClosed(generation, code, reason);
      },
      onError: (message: string) => {
        if (generation !== this.generation) {
          return;
        }
        this.lastError = message;
        console.info('[orca-rpc] ' + this.hostId + ' socket error: ' + message);
      }
    });
    this.ws = ws;
    console.info('[orca-rpc] ' + this.hostId + ' connecting to ' + this.endpoint);
    ws.connect(this.endpoint);
  }

  private armHandshakeTimer(generation: number): void {
    this.clearHandshakeTimer();
    this.handshakeTimer = setTimeout(() => {
      this.handshakeTimer = -1;
      if (generation !== this.generation || this.phase === 'connected') {
        return;
      }
      this.lastError = 'Handshake timed out';
      this.dropSocketForReconnect(generation);
    }, HANDSHAKE_TIMEOUT_MS);
  }

  private clearHandshakeTimer(): void {
    if (this.handshakeTimer !== -1) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = -1;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== -1) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = -1;
    }
  }

  private handleSocketMessage(data: string | ArrayBuffer, generation: number): void {
    if (generation !== this.generation) {
      return;
    }
    if (typeof data === 'string') {
      this.handleTextMessage(data, generation);
      return;
    }
    if (this.phase === 'awaiting-ready' || this.phase === 'awaiting-auth') {
      try {
        const text = utf8Decode(new Uint8Array(data));
        this.handleTextMessage(text, generation);
      } catch {
        this.lastError = 'Unexpected binary frame during handshake';
      }
      return;
    }
    if (this.phase !== 'connected') {
      return;
    }
    this.handleBinaryMessage(new Uint8Array(data), generation);
  }

  private handleTextMessage(text: string, generation: number): void {
    if (generation !== this.generation) {
      return;
    }
    if (this.phase === 'awaiting-ready') {
      if (this.session === null) {
        return;
      }
      const verdict = this.session.classifyReady(text);
      if (verdict !== 'accepted') {
        this.lastError = `E2EE ready refused (${verdict}: ${this.session.lastDiagnostic})`;
        this.failAuth(generation);
        return;
      }
      const authFrame = this.session.sealAuthToken(this.deviceToken);
      this.phase = 'awaiting-auth';
      if (this.ws === null || !this.ws.sendText(authFrame)) {
        this.lastError = 'Failed to send auth frame';
        this.dropSocketForReconnect(generation);
      }
      return;
    }
    if (this.phase === 'awaiting-auth') {
      if (this.session === null) {
        return;
      }
      const plaintext = this.session.openText(text);
      if (plaintext === null) {
        this.lastError = 'E2EE auth reply could not be decrypted';
        this.failAuth(generation);
        return;
      }
      const kind: E2EEAuthReplyKind = this.session.classifyAuthReply(plaintext);
      if (kind === 'authenticated') {
        this.onAuthenticated(generation);
      } else if (kind === 'rejected') {
        this.lastError = 'Device authorization rejected';
        this.failAuth(generation);
      } else {
        this.lastError = 'Invalid E2EE auth reply';
        this.failAuth(generation);
      }
      return;
    }
    if (this.phase !== 'connected' || this.session === null) {
      return;
    }
    const plaintext = this.session.openText(text);
    if (plaintext === null) {
      this.noteDecryptFailure(generation);
      return;
    }
    this.decryptFailures = 0;
    this.handleRpcText(plaintext);
  }

  private handleBinaryMessage(bytes: Uint8Array, generation: number): void {
    if (generation !== this.generation || this.phase !== 'connected' || this.session === null) {
      return;
    }
    const plaintext = this.session.openBinary(bytes);
    if (plaintext === null) {
      this.noteDecryptFailure(generation);
      return;
    }
    this.decryptFailures = 0;
    this.handleBinaryPlaintext(plaintext);
  }

  private noteDecryptFailure(generation: number): void {
    this.decryptFailures += 1;
    if (this.decryptFailures >= MAX_DECRYPT_FAILURES) {
      this.lastError = 'Too many E2EE decryption failures';
      this.dropSocketForReconnect(generation);
    }
  }

  private onAuthenticated(generation: number): void {
    if (generation !== this.generation) {
      return;
    }
    this.clearHandshakeTimer();
    this.phase = 'connected';
    this.authFailed = false;
    this.reconnectAttempt = 0;
    this.lastConnectedAt = Date.now();
    this.lastError = '';
    this.setState('connected');
    this.resolveWaiters();
    console.info('[orca-rpc] ' + this.hostId + ' connected');
    this.advertiseCapabilities();
    this.replaySubscriptions();
  }

  private advertiseCapabilities(): void {
    const params: JsonObject = {};
    params['clientCapabilities'] = this.clientCapabilities;
    this.request('runtime.clientCapabilities.update', params, { timeoutMs: 5000 }).catch(() => {
    });
  }

  private failAuth(generation: number): void {
    if (generation !== this.generation) {
      return;
    }
    this.authFailed = true;
    this.phase = 'failed';
    this.generation += 1;
    this.clearHandshakeTimer();
    const ws = this.ws;
    this.ws = null;
    if (ws !== null) {
      ws.close();
    }
    this.session = null;
    this.failAllPending(this.lastError);
    this.rejectWaiters(new Error(this.lastError));
    this.setState('auth-failed');
    console.info('[orca-rpc] ' + this.hostId + ' auth failed: ' + this.lastError);
  }

  private handleSocketClosed(generation: number, code: number, reason: string): void {
    if (generation !== this.generation) {
      return;
    }
    console.info('[orca-rpc] ' + this.hostId + ' socket closed: ' + code + ' ' + reason);
    this.clearHandshakeTimer();
    const ws = this.ws;
    this.ws = null;
    if (ws !== null) {
      ws.close();
    }
    this.session = null;
    this.phase = 'idle';
    this.failAllPending(this.lastError.length > 0 ? this.lastError : 'Connection interrupted');
    this.rejectWaiters(new Error(this.lastError.length > 0 ? this.lastError : 'Connection interrupted'));
    this.markSubscriptionsForReplay();
    if (this.intentionalClose) {
      this.setState('disconnected');
      return;
    }
    if (this.authFailed) {
      this.setState('auth-failed');
      return;
    }
    this.scheduleReconnect();
  }

  private dropSocketForReconnect(generation: number): void {
    if (generation !== this.generation) {
      return;
    }
    this.generation += 1;
    this.clearHandshakeTimer();
    const ws = this.ws;
    this.ws = null;
    if (ws !== null) {
      ws.close();
    }
    this.session = null;
    this.phase = 'idle';
    this.failAllPending(this.lastError.length > 0 ? this.lastError : 'Connection interrupted');
    this.rejectWaiters(new Error(this.lastError.length > 0 ? this.lastError : 'Connection interrupted'));
    this.markSubscriptionsForReplay();
    if (this.intentionalClose) {
      this.setState('disconnected');
      return;
    }
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.intentionalClose || this.authFailed) {
      return;
    }
    this.clearReconnectTimer();
    const delay = RECONNECT_DELAYS_MS[Math.min(this.reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)];
    this.reconnectAttempt += 1;
    this.setState('reconnecting');
    console.info('[orca-rpc] ' + this.hostId + ' reconnecting in ' + delay + 'ms');
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = -1;
      if (!this.intentionalClose && !this.authFailed) {
        this.openConnection();
      }
    }, delay);
  }

  private markSubscriptionsForReplay(): void {
    this.terminalStreams.clear();
    this.terminalSnapshots.clear();
    const ids = this.subscriptionIds();
    for (let index = 0; index < ids.length; index++) {
      const entry = this.subscriptions.get(ids[index]);
      if (entry !== undefined) {
        entry.sent = false;
        entry.subscriptionId = null;
      }
    }
  }

  private subscriptionIds(): string[] {
    const ids: string[] = [];
    this.subscriptions.forEach((value: SubscriptionEntry, key: string) => {
      ids.push(key);
    });
    return ids;
  }

  private replaySubscriptions(): void {
    const ids = this.subscriptionIds();
    for (let index = 0; index < ids.length; index++) {
      const entry = this.subscriptions.get(ids[index]);
      if (entry === undefined || entry.cancelled) {
        continue;
      }
      entry.sent = this.sendFrame(entry.id, entry.method, entry.params, entry.envelope);
    }
  }

  private rejectWaiters(error: Error): void {
    const waiters = this.connectWaiters.slice();
    this.connectWaiters = [];
    for (let index = 0; index < waiters.length; index++) {
      clearTimeout(waiters[index].timer);
      waiters[index].reject(error);
    }
  }

  private resolveWaiters(): void {
    const waiters = this.connectWaiters.slice();
    this.connectWaiters = [];
    for (let index = 0; index < waiters.length; index++) {
      clearTimeout(waiters[index].timer);
      waiters[index].resolve();
    }
  }

  private failAllPending(reason: string): void {
    const entries: PendingRequestEntry[] = [];
    this.pending.forEach((entry: PendingRequestEntry) => {
      entries.push(entry);
    });
    this.pending.clear();
    for (let index = 0; index < entries.length; index++) {
      clearTimeout(entries[index].timer);
      entries[index].reject(new Error(reason));
    }
  }

  private waitForConnected(timeoutMs: number): Promise<void> {
    if (this.state === 'connected') {
      return Promise.resolve();
    }
    if (this.state === 'auth-failed') {
      return Promise.reject(new Error(this.lastError.length > 0 ? this.lastError : 'Authentication failed'));
    }
    return new Promise<void>((resolve: () => void, reject: (error: Error) => void) => {
      const waiter: ConnectWaiter = {
        resolve: resolve,
        reject: reject,
        timer: setTimeout(() => {
          const index = this.connectWaiters.indexOf(waiter);
          if (index >= 0) {
            this.connectWaiters.splice(index, 1);
          }
          reject(new Error('Connection timed out'));
        }, timeoutMs)
      };
      this.connectWaiters.push(waiter);
    });
  }

  private nextRequestId(): string {
    this.requestCounter += 1;
    return `rpc-${this.requestCounter}-${Date.now()}`;
  }

  private buildWireRequest(
    id: string,
    method: string,
    params: Object | undefined,
    envelope: JsonObject | undefined
  ): JsonObject {
    const wire: JsonObject = {};
    wire['id'] = id;
    wire['deviceToken'] = this.deviceToken;
    wire['method'] = method;
    if (params !== undefined) {
      wire['params'] = params;
    }
    if (envelope !== undefined) {
      const keys = Object.keys(envelope);
      for (let index = 0; index < keys.length; index++) {
        const key = keys[index];
        if (key === 'id' || key === 'deviceToken' || key === 'method' || key === 'params') {
          continue;
        }
        wire[key] = envelope[key];
      }
    }
    return wire;
  }

  private sendFrame(
    id: string,
    method: string,
    params: Object | undefined,
    envelope: JsonObject | undefined
  ): boolean {
    if (this.phase !== 'connected' || this.session === null || this.ws === null) {
      return false;
    }
    if (!this.ws.isOpen()) {
      return false;
    }
    try {
      const wire = this.buildWireRequest(id, method, params, envelope);
      const sealed = this.session.sealText(JSON.stringify(wire));
      return this.ws.sendText(sealed);
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      return false;
    }
  }

  async request(
    method: string,
    params?: Object,
    options?: SendRequestOptions
  ): Promise<RpcResponse> {
    const timeoutMs = options?.timeoutMs ?? REQUEST_TIMEOUT_MS;
    if (options?.failWhenDisconnected === true && this.state !== 'connected') {
      throw new Error(`Not connected: ${method}`);
    }
    if (this.state !== 'connected') {
      await this.waitForConnected(timeoutMs);
    }
    if (this.state !== 'connected') {
      throw new Error(`Not connected: ${method}`);
    }
    if (options?.beforeSend !== undefined) {
      options.beforeSend();
    }
    const id = this.nextRequestId();
    return new Promise<RpcResponse>((resolve: (response: RpcResponse) => void,
      reject: (error: Error) => void) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          reject(new Error(`Request timed out: ${method}`));
        }
      }, timeoutMs);
      this.pending.set(id, {
        resolve: resolve,
        reject: reject,
        timer: timer
      });
      if (!this.sendFrame(id, method, params, options?.envelope)) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new Error(`Connection interrupted: ${method}`));
      }
    });
  }

  subscribe(
    method: string,
    params: Object | undefined,
    listener: StreamListener,
    options?: SubscribeOptions
  ): () => void {
    const id = this.nextRequestId();
    if (method === 'browser.screencast' && this.activeScreencastId !== null) {
      this.disposeSubscription(this.activeScreencastId);
    }
    const entry = new SubscriptionEntry(
      id,
      method,
      params,
      options?.envelope,
      listener,
      options?.onBinaryFrame
    );
    this.subscriptions.set(id, entry);
    if (method === 'browser.screencast') {
      this.activeScreencastId = id;
    }
    if (this.state === 'connected') {
      entry.sent = this.sendFrame(id, method, params, options?.envelope);
      if (!entry.sent) {
        this.removeSubscription(id);
        const failure: JsonObject = {};
        failure['type'] = 'error';
        failure['message'] = 'Connection interrupted';
        try {
          listener(failure);
        } catch {
          // Listener already failed.
        }
      }
    }
    return () => {
      this.disposeSubscription(id);
    };
  }

  private disposeSubscription(id: string): void {
    const entry = this.subscriptions.get(id);
    if (entry === undefined) {
      return;
    }
    entry.cancelled = true;
    this.removeSubscription(id);
    if (!entry.sent) {
      return;
    }
    if (entry.method === 'terminal.subscribe') {
      const params = entry.params;
      if (params !== undefined && params !== null) {
        const paramMap = params as JsonObject;
        const terminal = paramMap['terminal'];
        if (typeof terminal === 'string') {
          const client = paramMap['client'];
          let subscriptionId = terminal;
          let clientId: string | null = null;
          if (client !== undefined && client !== null) {
            const clientMap = client as JsonObject;
            const idValue = clientMap['id'];
            if (typeof idValue === 'string') {
              clientId = idValue;
              subscriptionId = `${terminal}:${idValue}`;
            }
          }
          const unsubscribeParams: JsonObject = {};
          unsubscribeParams['subscriptionId'] = subscriptionId;
          unsubscribeParams['requestId'] = id;
          if (clientId !== null) {
            const clientObj: JsonObject = {};
            clientObj['id'] = clientId;
            unsubscribeParams['client'] = clientObj;
          }
          this.sendFrame(this.nextRequestId(), 'terminal.unsubscribe', unsubscribeParams, entry.envelope);
        }
      }
      return;
    }
    if (entry.subscriptionId !== null) {
      const unsubscribeParams: JsonObject = {};
      unsubscribeParams['subscriptionId'] = entry.subscriptionId;
      const unsubscribeMethod = entry.method === 'session.tabs.subscribe'
        ? 'session.tabs.unsubscribe'
        : null;
      if (unsubscribeMethod !== null) {
        this.sendFrame(this.nextRequestId(), unsubscribeMethod, unsubscribeParams, entry.envelope);
      }
    }
  }

  private removeSubscription(id: string): void {
    this.subscriptions.delete(id);
    if (this.activeScreencastId === id) {
      this.activeScreencastId = null;
    }
    const streamIds: number[] = [];
    this.terminalStreams.forEach((subscriptionId: string, streamId: number) => {
      if (subscriptionId === id) {
        streamIds.push(streamId);
      }
    });
    for (let index = 0; index < streamIds.length; index++) {
      this.terminalStreams.delete(streamIds[index]);
      this.terminalSnapshots.delete(streamIds[index]);
    }
  }

  private handleRpcText(plaintext: string): void {
    let response: RpcResponse;
    try {
      response = JSON.parse(plaintext) as RpcResponse;
    } catch {
      console.info('[orca-rpc] invalid JSON from host');
      return;
    }
    if (response === null || typeof response !== 'object') {
      return;
    }
    const id = response.id;
    if (typeof id !== 'string' || id.length === 0) {
      return;
    }
    const subscription = this.subscriptions.get(id);
    if (subscription !== undefined) {
      this.handleStreamResponse(subscription, response);
      return;
    }
    const pending = this.pending.get(id);
    if (pending !== undefined) {
      this.pending.delete(id);
      clearTimeout(pending.timer);
      pending.resolve(response);
    }
  }

  private handleStreamResponse(entry: SubscriptionEntry, response: RpcResponse): void {
    if (entry.cancelled) {
      return;
    }
    if (response.ok === false || response.error !== undefined) {
      const error = response.error;
      const payload: JsonObject = {};
      payload['type'] = 'error';
      payload['message'] = error !== undefined ? error.message : 'Stream failed';
      if (error !== undefined) {
        const errorMap: JsonObject = {};
        errorMap['code'] = error.code;
        errorMap['message'] = error.message;
        payload['error'] = errorMap;
      }
      this.removeSubscription(entry.id);
      try {
        entry.listener(payload);
      } catch {
        // Listener failed; stream already retired.
      }
      return;
    }
    const result = response.result;
    if (result === undefined || result === null) {
      return;
    }
    if (typeof result === 'object') {
      const resultMap = result as JsonObject;
      const typeValue = resultMap['type'];
      if (typeValue === 'end') {
        this.removeSubscription(entry.id);
        try {
          entry.listener(resultMap);
        } catch {
          // Ignore.
        }
        return;
      }
      if (response.streaming === true) {
        if (typeValue === 'ready') {
          const subscriptionId = resultMap['subscriptionId'];
          if (typeof subscriptionId === 'string') {
            entry.subscriptionId = subscriptionId;
          }
        } else if (typeValue === 'subscribed') {
          const streamId = resultMap['streamId'];
          if (typeof streamId === 'number') {
            this.terminalStreams.set(streamId, entry.id);
          }
        }
      }
      try {
        entry.listener(resultMap);
      } catch (error) {
        console.info('[orca-rpc] stream listener failed: ' + String(error));
      }
    }
  }

  private handleBinaryPlaintext(bytes: Uint8Array): void {
    if (bytes.length === 0) {
      return;
    }
    if (bytes[0] === 0x74) {
      const frame = decodeTerminalStreamFrame(bytes);
      if (frame === null) {
        return;
      }
      const entryId = this.terminalStreams.get(frame.streamId);
      if (entryId === undefined) {
        return;
      }
      const entry = this.subscriptions.get(entryId);
      if (entry === undefined || entry.cancelled) {
        return;
      }
      this.deliverTerminalFrame(frame, entry);
      return;
    }
    if (bytes[0] === 0x62) {
      if (this.activeScreencastId === null) {
        return;
      }
      const entry = this.subscriptions.get(this.activeScreencastId);
      if (entry === undefined || entry.cancelled || entry.onBinaryFrame === undefined) {
        return;
      }
      const frame = decodeScreencastFrame(bytes);
      if (frame === null) {
        return;
      }
      try {
        entry.onBinaryFrame(frame);
      } catch (error) {
        console.info('[orca-screencast] listener failed: ' + String(error));
      }
    }
  }

  private deliverTerminalFrame(frame: TerminalStreamFrame, entry: SubscriptionEntry): void {
    const streamId = frame.streamId;
    if (frame.opcode === TerminalStreamOpcodeOutput) {
      const payload: JsonObject = {};
      payload['type'] = 'data';
      payload['streamId'] = streamId;
      payload['chunk'] = decodeTerminalText(frame.payload);
      entry.listener(payload);
      return;
    }
    if (frame.opcode === TerminalStreamOpcodeOutputSpan) {
      const span = decodeTerminalJson(frame.payload);
      if (span !== null) {
        const data = span['data'];
        if (typeof data === 'string') {
          const payload: JsonObject = {};
          payload['type'] = 'data';
          payload['streamId'] = streamId;
          payload['chunk'] = data;
          entry.listener(payload);
          return;
        }
      }
      const payload: JsonObject = {};
      payload['type'] = 'error';
      payload['streamId'] = streamId;
      payload['message'] = 'Invalid terminal output span';
      entry.listener(payload);
      return;
    }
    if (frame.opcode === TerminalStreamOpcodeSnapshotStart) {
      const meta = decodeTerminalJson(frame.payload);
      if (meta !== null) {
        this.terminalSnapshots.set(streamId, new TerminalSnapshot(streamId, meta));
      }
      return;
    }
    if (frame.opcode === TerminalStreamOpcodeSnapshotChunk) {
      const snapshot = this.terminalSnapshots.get(streamId);
      if (snapshot !== undefined) {
        snapshot.chunks.push(decodeTerminalText(frame.payload));
      }
      return;
    }
    if (frame.opcode === TerminalStreamOpcodeSnapshotEnd) {
      const snapshot = this.terminalSnapshots.get(streamId);
      if (snapshot === undefined) {
        return;
      }
      this.terminalSnapshots.delete(streamId);
      const meta = snapshot.meta;
      const kind = meta['kind'] === 'resized' ? 'resized' : 'scrollback';
      meta['type'] = kind;
      meta['streamId'] = streamId;
      meta['serialized'] = snapshot.chunks.join('');
      entry.listener(meta);
      return;
    }
    if (frame.opcode === TerminalStreamOpcodeResized) {
      const meta = decodeTerminalJson(frame.payload);
      if (meta !== null) {
        meta['type'] = 'resized';
        meta['streamId'] = streamId;
        entry.listener(meta);
      }
      return;
    }
    if (frame.opcode === TerminalStreamOpcodeMetadata) {
      const meta = decodeTerminalJson(frame.payload);
      if (meta !== null) {
        meta['type'] = 'metadata';
        meta['streamId'] = streamId;
        entry.listener(meta);
      }
      return;
    }
    if (frame.opcode === TerminalStreamOpcodeError) {
      const payload: JsonObject = {};
      payload['type'] = 'error';
      payload['streamId'] = streamId;
      payload['message'] = decodeTerminalText(frame.payload);
      entry.listener(payload);
      return;
    }
    const payload: JsonObject = {};
    payload['type'] = 'error';
    payload['streamId'] = streamId;
    payload['message'] = `Unsupported terminal stream frame (opcode ${frame.opcode}).`;
    entry.listener(payload);
  }
}
