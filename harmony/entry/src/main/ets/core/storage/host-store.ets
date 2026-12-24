import { asset } from '@kit.AssetStoreKit';
import { AppContext } from '../app/app-context';
import { HostProfile } from '../model/host';
import { utf8Decode, utf8Encode } from '../util/bytes';

const HOSTS_KEY = 'hosts.v1';
const TOKEN_ALIAS_PREFIX = 'orca.host.token.';

function sanitizeHosts(raw: string): HostProfile[] {
  if (raw.length === 0) {
    return [];
  }
  let parsed: HostProfile[];
  try {
    parsed = JSON.parse(raw) as HostProfile[];
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) {
    return [];
  }
  const hosts: HostProfile[] = [];
  for (let index = 0; index < parsed.length; index++) {
    const item = parsed[index];
    if (
      item === null ||
      typeof item !== 'object' ||
      typeof item.id !== 'string' ||
      typeof item.name !== 'string' ||
      typeof item.endpoint !== 'string' ||
      typeof item.publicKeyB64 !== 'string'
    ) {
      continue;
    }
    const host: HostProfile = {
      id: item.id,
      name: item.name,
      endpoint: item.endpoint,
      publicKeyB64: item.publicKeyB64,
      lastConnected: typeof item.lastConnected === 'number' ? item.lastConnected : 0,
      createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now()
    };
    if (typeof item.pairedDeviceId === 'string') {
      host.pairedDeviceId = item.pairedDeviceId;
    }
    if (typeof item.installationId === 'string') {
      host.installationId = item.installationId;
    }
    if (typeof item.appVersion === 'string') {
      host.appVersion = item.appVersion;
    }
    hosts.push(host);
  }
  return hosts;
}

export class HostStore {
  private static cache: HostProfile[] | null = null;

  static list(): HostProfile[] {
    if (HostStore.cache !== null) {
      return HostStore.cache.slice();
    }
    const prefs = AppContext.prefs();
    if (prefs === null) {
      HostStore.cache = [];
      return [];
    }
    let raw: string = '';
    try {
      const value = prefs.getSync(HOSTS_KEY, '[]');
      if (typeof value === 'string') {
        raw = value;
      }
    } catch (error) {
      console.info('[orca] failed to read hosts: ' + String(error));
    }
    HostStore.cache = sanitizeHosts(raw);
    return HostStore.cache.slice();
  }

  static get(hostId: string): HostProfile | null {
    const hosts = HostStore.list();
    for (let index = 0; index < hosts.length; index++) {
      if (hosts[index].id === hostId) {
        return hosts[index];
      }
    }
    return null;
  }

  private static persist(hosts: HostProfile[]): boolean {
    HostStore.cache = hosts.slice();
    const prefs = AppContext.prefs();
    if (prefs === null) {
      return false;
    }
    try {
      prefs.putSync(HOSTS_KEY, JSON.stringify(hosts));
      prefs.flushSync();
      return true;
    } catch (error) {
      console.info('[orca] failed to persist hosts: ' + String(error));
      return false;
    }
  }

  static writeToken(hostId: string, token: string): boolean {
    const attributes: asset.AssetMap = new Map();
    attributes.set(asset.Tag.ALIAS, utf8Encode(TOKEN_ALIAS_PREFIX + hostId));
    attributes.set(asset.Tag.SECRET, utf8Encode(token));
    attributes.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_FIRST_UNLOCKED);
    attributes.set(asset.Tag.CONFLICT_RESOLUTION, asset.ConflictResolution.OVERWRITE);
    try {
      asset.addSync(attributes);
      return true;
    } catch (error) {
      console.info('[orca] failed to store device token: ' + String(error));
      return false;
    }
  }

  static readToken(hostId: string): string | null {
    const query: asset.AssetMap = new Map();
    query.set(asset.Tag.ALIAS, utf8Encode(TOKEN_ALIAS_PREFIX + hostId));
    query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL);
    try {
      const results = asset.querySync(query);
      if (results.length === 0) {
        return null;
      }
      const secret = results[0].get(asset.Tag.SECRET);
      if (secret === undefined) {
        return null;
      }
      const bytes = secret as Uint8Array;
      const token = utf8Decode(bytes);
      return token.length > 0 ? token : null;
    } catch (error) {
      console.info('[orca] failed to read device token: ' + String(error));
      return null;
    }
  }

  static deleteToken(hostId: string): void {
    const query: asset.AssetMap = new Map();
    query.set(asset.Tag.ALIAS, utf8Encode(TOKEN_ALIAS_PREFIX + hostId));
    try {
      asset.removeSync(query);
    } catch (error) {
      console.info('[orca] failed to delete device token: ' + String(error));
    }
  }

  static saveHost(host: HostProfile, token: string): boolean {
    if (!HostStore.writeToken(host.id, token)) {
      return false;
    }
    const hosts = HostStore.list();
    let found = false;
    for (let index = 0; index < hosts.length; index++) {
      if (hosts[index].id === host.id) {
        hosts[index] = host;
        found = true;
        break;
      }
    }
    if (!found) {
      hosts.push(host);
    }
    return HostStore.persist(hosts);
  }

  static updateHost(host: HostProfile): boolean {
    const hosts = HostStore.list();
    for (let index = 0; index < hosts.length; index++) {
      if (hosts[index].id === host.id) {
        hosts[index] = host;
        return HostStore.persist(hosts);
      }
    }
    return false;
  }

  static removeHost(hostId: string): boolean {
    HostStore.deleteToken(hostId);
    const hosts = HostStore.list();
    const next: HostProfile[] = [];
    for (let index = 0; index < hosts.length; index++) {
      if (hosts[index].id !== hostId) {
        next.push(hosts[index]);
      }
    }
    return HostStore.persist(next);
  }
}
