import fflateModule from '../vendor/fflate-umd.js';
import { readDirectAlternatives } from './DirectEndpoints';
import { settleRuntimeCapabilities } from './RuntimeCapabilities';
import { common } from '@kit.AbilityKit';
import { SpikeRpcClient, RpcResponse, RpcSuccess } from './SpikeRpcClient';
import { HostMeta, updateDirectAlternatives, updateRelayCredential, getRelayCredential, getDeviceToken, RelayCredentialFence } from '../storage/HostStore';
import { RelayCredential, RelayEndpoint, relayConnectUrl } from './RelayProtocol';
import { RelayDirectorRefusedError, resolveRelayEndpoint } from './RelayRouting';
import { rotateRelayCredential } from './RelayCredentialManager';
import { appendLog, LOG_LEVEL_INFO, LOG_LEVEL_SUCCESS, LOG_LEVEL_WARN, LOG_LEVEL_ERROR } from '../diagnostics/ConnectionLogStore';
import { directPath, RelayHostReachability } from '../diagnostics/ConnectionDiagnostics';

export type SessionPhase = 'idle' | 'connecting' | 'handshaking' | 'connected' | 'reconnecting' | 'stopped' | 'auth-failed';
type Listener = (phase: SessionPhase, detail: string) => void;
const STALE_DIAL_AGE_MS = 2000;
// One budget for every Direct endpoint of an attempt group, so silent endpoints cannot hold Relay back.
const DIRECT_DIAL_BUDGET_MS = 10000;
const RELAY_DIAL_TIMEOUT_MS = 30000;
const HEALTH_PROBE_MS = 20000;

export class HostSession {
  private client: SpikeRpcClient | null = null;
  private meta: HostMeta;
  private token: string;
  private credential: RelayCredential | null;
  private context: common.Context | null;
  private stopped: boolean = true;
  private attempt: number = 0;
  private dialStartedAt: number = 0;
  private reconnectTimer: number = -1;
  private probeTimer: number = -1;
  private upgradeTimer: number = -1;
  private upgradeClient: SpikeRpcClient | null = null;
  private useRelayNext: boolean = false;
  private graceNext: boolean = false;
  private usingGrace: boolean = false;
  private directorNext: boolean = false;
  private activePath: string = 'lan';
  private pendingPath?: string;
  private phase: SessionPhase = 'idle';
  private connectedAt: number | null = null;
  private directEndpoint: string;
  private attemptedDirect: Set<string> = new Set();
  private directDeadlineAt: number = 0;
  // An endpoint chosen to continue its group while that group's budget ran, and not dialed yet.
  private continuingDirect: boolean = false;
  // The Direct endpoints a dial of which outlived its group's budget in this session, until one connects.
  private spentDirect: Set<string> = new Set();
  private nextEndpointRefresh: number = 0;
  private readonly relayReachability: RelayHostReachability | null;
  private rotating: boolean = false;
  private ownerSuperseded: boolean = false;
  private listeners: Listener[] = [];
  private logSink: ((line: string) => void) | null = null;

  constructor(meta: HostMeta, token: string, credential?: RelayCredential, context?: common.Context) {
    this.meta = meta; this.token = token; this.credential = credential ?? null; this.context = context ?? null;
    this.directEndpoint = meta.endpoint;
    this.relayReachability = meta.relay ? new RelayHostReachability() : null;
  }
  setLogSink(sink: (line: string) => void): void { this.logSink = sink; }
  addListener(listener: Listener): () => void {
    this.listeners.push(listener);
    return (): void => { this.listeners = this.listeners.filter((held: Listener): boolean => held !== listener); };
  }
  getClient(): SpikeRpcClient | null { return this.client; }
  getActivePath(): string { return this.activePath; }
  getPendingPath(): string | undefined { return this.pendingPath; }
  getPhase(): SessionPhase { return this.phase; }
  getConnectedAt(): number | null { return this.connectedAt; }
  getReconnectAttempt(): number { return this.attempt; }
  getRelayHostReachability(): string { return this.relayReachability?.current() ?? 'connecting'; }
  private publish(phase: SessionPhase, detail: string): void {
    this.phase = phase;
    this.listeners.slice().forEach((listener: Listener): void => listener(phase, detail));
  }
  private log(line: string): void { if (this.logSink) { this.logSink(line); } }
  private record(level: string, message: string, code?: string, path?: string, closeCode?: number,
    relayCredentialRejected?: boolean): void {
    let context = this.context;
    if (context) {
      appendLog(context, level, message, '', this.meta.id, code, path, closeCode, relayCredentialRejected).catch(() => {});
    }
  }
  start(): void {
    if (!this.stopped) { return; }
    this.stopped = false;
    this.record(LOG_LEVEL_INFO, '正在连接桌面', 'client-session-started');
    this.dial();
  }
  stop(): void {
    this.stopped = true; this.pendingPath = undefined; this.continuingDirect = false; this.clearTimers();
    let old = this.client; this.client = null;
    if (old) { old.close(); }
    let upgrade = this.upgradeClient; this.upgradeClient = null;
    if (upgrade) { upgrade.close(); }
    this.publish('stopped', '已断开');
  }
  revive(networkChanged: boolean = false): void {
    if (this.stopped) { return; }
    if (this.reconnectTimer >= 0) { this.dial(); return; }
    let client = this.client;
    if (!client) { return; }
    if (this.phase === 'connected') {
      this.checkHealth(client);
      if (networkChanged && this.activePath === 'relay' && !this.upgradeClient) { this.scheduleDirectUpgrade(client, 0); }
    } else if (networkChanged && this.pendingPath && Date.now() - this.dialStartedAt >= STALE_DIAL_AGE_MS) {
      this.useRelayNext = this.pendingPath === 'relay';
      this.graceNext = this.graceNext || this.usingGrace;
      this.client = null; client.close();
      this.dial();
    }
  }
  private clearTimers(): void {
    if (this.reconnectTimer >= 0) { clearTimeout(this.reconnectTimer); this.reconnectTimer = -1; }
    if (this.probeTimer >= 0) { clearTimeout(this.probeTimer); this.probeTimer = -1; }
    if (this.upgradeTimer >= 0) { clearTimeout(this.upgradeTimer); this.upgradeTimer = -1; }
  }
  private dial(): void {
    if (this.stopped) { return; }
    this.clearTimers();
    this.usingGrace = false;
    // An endpoint chosen to continue its group is dialed inside that group's budget. If that ran out first,
    // the budget is spent as a failure now would find it: Relay takes over, or the endpoint has a budget of its own.
    let continuing = this.continuingDirect; this.continuingDirect = false;
    if (continuing && this.directDeadlineAt <= Date.now()) {
      if (this.canRelay()) { this.useRelayNext = true; } else { this.directDeadlineAt = Date.now() + DIRECT_DIAL_BUDGET_MS; }
    }
    let useRelay = this.useRelayNext && this.meta.relay !== undefined && this.credential !== null;
    this.useRelayNext = false; this.pendingPath = useRelay ? 'relay' : directPath(this.directEndpoint);
    this.dialStartedAt = Date.now();
    // A Direct attempt group opens its budget once; each endpoint after the first spends what is left of it.
    // One whose budget is spent is over, whatever came next: a Relay dial, an upgrade attempt, a stop.
    if (!useRelay && (this.attemptedDirect.size === 0 || this.directDeadlineAt <= Date.now())) { this.openDirectGroup(); }
    let budget = useRelay ? RELAY_DIAL_TIMEOUT_MS : Math.max(1, this.directDeadlineAt - Date.now());
    let client = new SpikeRpcClient(budget); this.client = client;
    client.setFflate(fflateModule); client.setLogSink((line: string): void => this.log(line));
    client.onSocketClosed((): void => this.retry(client));
    this.publish(this.attempt === 0 ? 'connecting' : 'reconnecting', useRelay ? '正在通过 Relay 连接' : '正在连接');
    this.connectAttempt(client, useRelay).then((): void => {
      if (this.stopped || this.client !== client) { client.close(); return; }
      this.markConnected(this.pendingPath === 'relay');
      this.refreshDirectEndpoints(client);
      this.probeLater(client);
      if (this.activePath === 'relay') { this.scheduleDirectUpgrade(client); }
      this.bookkeep(client).catch((): void => this.log('Relay 凭证更新暂未完成，将在下次认证后核对'));
    }).catch((error: Error): void => this.retry(client, false, error));
  }
  private markConnected(relay: boolean): void {
    this.activePath = relay ? 'relay' : directPath(this.directEndpoint); this.directorNext = false;
    this.attemptedDirect.clear(); this.nextEndpointRefresh = 0;
    if (!relay) { this.spentDirect.delete(this.directEndpoint); }
    this.relayReachability?.clear();
    this.pendingPath = undefined; this.connectedAt = Date.now();
    this.record(LOG_LEVEL_SUCCESS, '已连接', relay ? 'relay-connected' : 'direct-connected', this.activePath);
    this.publish('connected', this.meta.name);
  }

  private refreshDirectEndpoints(client: SpikeRpcClient): void {
    const context = this.context;
    if (!context || Date.now() < this.nextEndpointRefresh) { return; }
    this.nextEndpointRefresh = Date.now() + 60000;
    let current = (): boolean => !this.stopped && this.client === client;
    readDirectAlternatives(client, this.meta.endpoint).then(async (endpoints: string[] | null): Promise<void> => {
      if (!current() || endpoints === null) { return; }
      this.meta.directAlternatives = endpoints;
      await updateDirectAlternatives(context, this.meta, endpoints, current);
    }).catch(() => {});
  }

  /** Every Direct endpoint in turn, the primary first, sharing one budget. One opened on the endpoint that
   *  carried a connection dials it again first: it counts as tried, so the rest follow in their usual order. */
  private openDirectGroup(reopen: boolean = false): void {
    this.attemptedDirect.clear();
    if (reopen) { this.attemptedDirect.add(this.directEndpoint); } else { this.directEndpoint = this.meta.endpoint; }
    this.directDeadlineAt = Date.now() + DIRECT_DIAL_BUDGET_MS;
  }

  private nextDirect(): boolean {
    this.attemptedDirect.add(this.directEndpoint);
    let endpoints = [this.meta.endpoint].concat(this.meta.directAlternatives ?? []);
    let next = endpoints.find((endpoint: string): boolean => !this.attemptedDirect.has(endpoint));
    this.directEndpoint = next ?? this.meta.endpoint;
    if (!next) { this.attemptedDirect.clear(); }
    return next !== undefined;
  }

  private relayFence(credential: RelayCredential): RelayCredentialFence {
    let fence: RelayCredentialFence = { deviceToken: this.token, hash: credential.hash, version: credential.version, pendingReqId: credential.pendingReqId };
    return fence;
  }
  private async connectAttempt(client: SpikeRpcClient, useRelay: boolean): Promise<void> {
    let onHandshakeStarted = (): void => {
      if (!this.stopped && this.client === client) { this.publish('handshaking', ''); }
    };
    if (this.context && this.meta.relay) {
      let owner = await getDeviceToken(this.context, this.meta.id);
      if (owner !== this.token) { this.ownerSuperseded = true; throw new Error('Connection owner was superseded'); }
      if (this.stopped || this.client !== client) { throw new Error('Connection cancelled'); }
      // Only a Relay dial needs the stored credential: a Direct one must not fail because that read did.
      if (useRelay) {
        this.credential = await getRelayCredential(this.context, this.meta.id);
        if (this.stopped || this.client !== client) { throw new Error('Connection cancelled'); }
      }
    }
    if (!useRelay || !this.meta.relay || !this.credential) {
      this.pendingPath = directPath(this.directEndpoint);
      if (!this.credential && this.context && this.meta.relay) { this.readCredentialLater(client); }
      await client.connect(this.directEndpoint, this.token, this.meta.publicKeyB64, 'v2', onHandshakeStarted);
      await settleRuntimeCapabilities(client); return;
    }
    let endpoint = this.meta.relay;
    let credential = this.credential;
    let grace = (this.graceNext || credential.expiresAt <= Date.now()) && credential.graceToken && credential.graceVersion && (credential.graceExpiresAt ?? 0) > Date.now();
    this.graceNext = false; this.usingGrace = Boolean(grace);
    let token = grace ? credential.graceToken! : credential.token;
    let version = grace ? credential.graceVersion! : credential.version;
    if (this.directorNext) {
      let next = await resolveRelayEndpoint(endpoint, token, this.meta.publicKeyB64);
      if (this.stopped || this.client !== client) { throw new Error('Connection cancelled'); }
      if (this.context) { await updateRelayCredential(this.context, this.meta.id, credential, next, this.relayFence(credential)); }
      if (this.stopped || this.client !== client) { throw new Error('Connection cancelled'); }
      this.meta.relay = next; endpoint = next;
    }
    if (this.stopped || this.client !== client) { throw new Error('Connection cancelled'); }
    client.configureRelay({ relayHostId: endpoint.relayHostId, credential: token, credentialKind: 'resume', credentialVersion: version });
    await client.connect(relayConnectUrl(endpoint.cellUrl, endpoint.relayHostId), this.token, this.meta.publicKeyB64, 'v2', onHandshakeStarted);
    await settleRuntimeCapabilities(client);
  }
  /** A Direct dial needs no Relay credential; the Relay fallback after it fails might, so one not loaded
   *  yet is read meanwhile. A failed read leaves it unloaded, as an absent credential is. */
  private readCredentialLater(client: SpikeRpcClient): void {
    let context = this.context;
    if (!context) { return; }
    getRelayCredential(context, this.meta.id).then((latest: RelayCredential | null): void => {
      if (!this.stopped && this.client === client) { this.credential = latest; }
    }).catch((): void => {});
  }
  /** The fallback needs a cell and a credential that is still usable. */
  private canRelay(): boolean {
    let credential = this.credential;
    return this.meta.relay !== undefined && credential !== null
      && (credential.expiresAt > Date.now() || (credential.graceExpiresAt ?? 0) > Date.now());
  }
  private retry(client: SpikeRpcClient, livenessFailed: boolean = false, error?: Error): void {
    if (this.stopped || this.client !== client || this.reconnectTimer >= 0) { return; }
    let wasConnected = this.phase === 'connected';
    // How long the connection held. One that dropped before its first health probe was not a stable one.
    let held = wasConnected ? Date.now() - (this.connectedAt ?? 0) : null;
    let path = wasConnected ? this.activePath : this.pendingPath ?? directPath(this.directEndpoint);
    let wasRelay = path === 'relay';
    let usedDirector = wasRelay && this.directorNext;
    if (usedDirector) { this.directorNext = false; }
    let code = wasRelay && error instanceof RelayDirectorRefusedError ? 4401 : client.getRelayCloseCode();
    this.clearTimers(); this.client = null; client.close();
    if (this.upgradeClient) { this.upgradeClient.close(); this.upgradeClient = null; }
    if (client.authenticationRejected() || this.ownerSuperseded) {
      this.pendingPath = undefined;
      this.record(LOG_LEVEL_ERROR, '凭证已失效，请重新配对', 'authentication-rejected', path);
      this.stopped = true; this.publish('auth-failed', '凭证已失效，请重新配对'); return;
    }
    // A refusal is confirmed only by the cell's own hello or by the director; a bare 4401 close is not.
    let relayCredentialRejected = wasRelay && (client.relayCredentialRejected() || error instanceof RelayDirectorRefusedError);
    if (wasRelay) {
      this.relayReachability?.record(code, client.getRelayCloseReason(), relayCredentialRejected, wasRelay && client.relayCredentialRejected());
    }
    let failure = livenessFailed ? 'liveness-timeout'
      : path === 'relay' ? (wasConnected ? 'relay-session-failed' : 'relay-dial-failed')
      : client.getDeadlineFailure() || 'socket-closed';
    this.record(LOG_LEVEL_WARN, '连接中断，正在重试', failure, path, path === 'relay' ? code : undefined, relayCredentialRejected);
    // A connection that held through a health probe was a stable one: the retries start over after it. One
    // that dropped before keeps the pacing the retries had, so a connection that closes at once is not
    // redialed at once, over and over.
    if (held !== null && held >= HEALTH_PROBE_MS) { this.attempt = 0; }
    this.attempt++;
    let canRelay = this.canRelay();
    let pacing = Math.min(10000, 1000 * Math.pow(2, Math.min(this.attempt - 1, 4)));
    let delay = pacing;
    let withinBudget = Date.now() < this.directDeadlineAt;
    // A dial that outlived its group's budget was not answered.
    if (!wasRelay && !wasConnected && !withinBudget) { this.spentDirect.add(this.directEndpoint); }
    if (!wasRelay && wasConnected && !canRelay && this.spentDirect.size > 0) {
      // No Relay to fall back on while an endpoint was not answered: the one that carried the connection is
      // dialed again first, the start of a new group. The others follow in their usual order.
      this.openDirectGroup(true); delay = 0;
    } else if (!wasRelay && withinBudget && this.nextDirect()) { delay = 0; this.continuingDirect = true; }
    else if (!wasRelay && canRelay) { this.useRelayNext = true; delay = 0; }
    else if (!wasRelay && !withinBudget && this.nextDirect()) {
      // No Relay to fall back on: an endpoint not tried yet gets the next budget.
      this.directDeadlineAt = Date.now() + DIRECT_DIAL_BUDGET_MS; delay = 0;
    } else if (!wasRelay) { this.attemptedDirect.clear(); }
    else if (wasRelay && canRelay && code === 4401 && this.credential!.graceToken && (this.credential!.graceExpiresAt ?? 0) > Date.now() && !this.usingGrace) {
      this.useRelayNext = true; this.graceNext = true; delay = 1000;
    } else if (wasRelay && canRelay && !usedDirector && [0, 1006, 4409, 4503].includes(code)) {
      this.useRelayNext = true; this.directorNext = true;
    }
    if (held !== null && held < HEALTH_PROBE_MS) { delay = pacing; }
    this.pendingPath = this.useRelayNext ? 'relay' : directPath(this.directEndpoint);
    this.log('连接中断，正在重试');
    this.publish('reconnecting', delay === 0 ? (this.useRelayNext ? '正在切换到 Relay' : '正在连接') : `${Math.ceil(delay / 1000)} 秒后重试`);
    this.reconnectTimer = setTimeout((): void => { this.reconnectTimer = -1; this.dial(); }, delay);
  }
  private async bookkeep(client: SpikeRpcClient): Promise<void> {
    if (!this.context || !this.credential || !this.meta.relay || this.rotating) { return; }
    this.rotating = true;
    try {
      let confirmation = client.getResumeConfirmation();
      if (confirmation && confirmation['acceptedAs'] === 'current' && confirmation['renewed'] === true
        && confirmation['currentVersion'] === this.credential.version && typeof confirmation['resumeExpiresAt'] === 'number') {
        this.credential.expiresAt = confirmation['resumeExpiresAt'];
        await updateRelayCredential(this.context, this.meta.id, this.credential, undefined, this.relayFence(this.credential));
      }
      if (this.stopped || this.client !== client) { return; }
      if (this.credential.pendingToken || this.credential.expiresAt - Date.now() <= 7 * 86400000) {
        let rotated = await rotateRelayCredential(this.context, this.meta, this.credential, client);
        // The rotation stored the credential and the cell together. A session still running adopts that pair
        // even if its socket closed meanwhile; the storage fence already guards the write.
        if (!this.stopped) { this.credential = rotated.credential; this.meta.relay = rotated.endpoint; }
      }
    } finally {
      try {
        if (this.context && !this.stopped && await getDeviceToken(this.context, this.meta.id) === this.token) {
          let latest = await getRelayCredential(this.context, this.meta.id);
          if (latest && (!this.credential || latest.version >= this.credential.version)) { this.credential = latest; }
        }
      } catch (e) { }
      this.rotating = false;
    }
  }
  private probeLater(client: SpikeRpcClient): void {
    if (this.probeTimer >= 0) { clearTimeout(this.probeTimer); }
    this.probeTimer = setTimeout((): void => {
      this.probeTimer = -1;
      this.checkHealth(client);
    }, HEALTH_PROBE_MS);
  }
  private healthClient: SpikeRpcClient | null = null;
  private checkHealth(client: SpikeRpcClient): void {
    if (this.stopped || this.client !== client || this.healthClient === client) { return; }
    this.healthClient = client;
    client.request('status.get', null, 5000).then((response: RpcResponse): void => {
      if (this.stopped || this.client !== client) { return; }
      if (response instanceof RpcSuccess) {
        this.probeLater(client); this.refreshDirectEndpoints(client); this.bookkeep(client).catch((): void => {});
      } else { this.retry(client, true); }
    }).catch((): void => this.retry(client, true)).finally((): void => {
      if (this.healthClient === client) { this.healthClient = null; }
    });
  }
  private scheduleDirectUpgrade(relay: SpikeRpcClient, delay: number = 30000): void {
    if (this.upgradeTimer >= 0) { clearTimeout(this.upgradeTimer); }
    this.upgradeTimer = setTimeout((): void => {
      this.upgradeTimer = -1;
      if (this.stopped || this.client !== relay) { return; }
      let candidate = new SpikeRpcClient(5000); this.upgradeClient = candidate;
      candidate.setFflate(fflateModule); candidate.setLogSink((line: string): void => this.log(line));
      candidate.connect(this.directEndpoint, this.token, this.meta.publicKeyB64, 'v2').then(async (): Promise<void> => {
        await settleRuntimeCapabilities(candidate);
        if (this.stopped || this.client !== relay || this.upgradeClient !== candidate) { candidate.close(); return; }
        this.clearTimers(); this.upgradeClient = null; this.client = candidate;
        candidate.onSocketClosed((): void => this.retry(candidate));
        this.markConnected(false); relay.close(); this.probeLater(candidate); this.refreshDirectEndpoints(candidate);
      }).catch((): void => {
        candidate.close();
        if (this.upgradeClient !== candidate) { return; }
        this.upgradeClient = null;
        if (!this.stopped && this.client === relay) { this.scheduleDirectUpgrade(relay, this.nextDirect() ? 1000 : 30000); }
      });
    }, delay);
  }
}
