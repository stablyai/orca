import { HostProfile } from '../model/host';
import { HostStore } from '../storage/host-store';
import { RpcClient } from '../transport/rpc-client';
import { ConnectionState } from '../transport/rpc-types';

type HostStateListener = (state: ConnectionState) => void;

export class HostManager {
  private static clients: Map<string, RpcClient> = new Map();
  private static listeners: Map<string, HostStateListener[]> = new Map();
  private static states: Map<string, ConnectionState> = new Map();
  private static autoConnected: Set<string> = new Set();

  static getClient(hostId: string): RpcClient | null {
    return HostManager.clients.get(hostId) ?? null;
  }

  static getState(hostId: string): ConnectionState {
    return HostManager.states.get(hostId) ?? 'disconnected';
  }

  static subscribe(hostId: string, listener: HostStateListener): () => void {
    let list = HostManager.listeners.get(hostId);
    if (list === undefined) {
      list = [];
      HostManager.listeners.set(hostId, list);
    }
    list.push(listener);
    return () => {
      const current = HostManager.listeners.get(hostId);
      if (current === undefined) {
        return;
      }
      const index = current.indexOf(listener);
      if (index >= 0) {
        current.splice(index, 1);
      }
    };
  }

  private static notify(hostId: string, state: ConnectionState): void {
    HostManager.states.set(hostId, state);
    const list = HostManager.listeners.get(hostId);
    if (list === undefined) {
      return;
    }
    const copy = list.slice();
    for (let index = 0; index < copy.length; index++) {
      try {
        copy[index](state);
      } catch (error) {
        console.info('[orca] host state listener failed: ' + String(error));
      }
    }
  }

  static ensureClient(host: HostProfile): RpcClient | null {
    const existing = HostManager.clients.get(host.id);
    if (existing !== null && existing !== undefined) {
      return existing;
    }
    const token = HostStore.readToken(host.id);
    if (token === null) {
      HostManager.notify(host.id, 'auth-failed');
      return null;
    }
    const client = new RpcClient(host.id, host.endpoint, token, host.publicKeyB64);
    client.onStateChange((state: ConnectionState) => {
      if (HostManager.clients.get(host.id) === client) {
        if (state === 'connected') {
          const current = HostStore.get(host.id);
          if (current !== null) {
            current.lastConnected = Date.now();
            HostStore.updateHost(current);
          }
        }
        HostManager.notify(host.id, state);
      }
    });
    HostManager.clients.set(host.id, client);
    HostManager.states.set(host.id, 'connecting');
    return client;
  }

  static connect(host: HostProfile): RpcClient | null {
    const client = HostManager.ensureClient(host);
    if (client !== null) {
      client.connect();
    }
    return client;
  }

  static autoConnect(host: HostProfile): void {
    if (HostManager.autoConnected.has(host.id)) {
      return;
    }
    HostManager.autoConnected.add(host.id);
    HostManager.connect(host);
  }

  static forget(hostId: string): void {
    const client = HostManager.clients.get(hostId);
    if (client !== null && client !== undefined) {
      client.close();
    }
    HostManager.clients.delete(hostId);
    HostManager.states.delete(hostId);
    HostManager.autoConnected.delete(hostId);
  }

  static reconnectWithHost(host: HostProfile): void {
    HostManager.forget(host.id);
    HostManager.connect(host);
  }

  static remove(hostId: string): void {
    HostManager.forget(hostId);
    HostManager.listeners.delete(hostId);
  }
}
