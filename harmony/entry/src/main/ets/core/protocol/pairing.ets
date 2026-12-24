import { decodeBase64Url, decodeCanonicalBase64, utf8Decode } from '../util/bytes';

const PAIRING_INPUT_MAX_CHARACTERS = 8192;

export interface PairingRelay {
  v?: number;
  directorUrl?: string;
  cellUrl?: string;
  assignmentEpoch?: number;
  relayHostId?: string;
  inviteToken?: string;
  e2eeFraming?: number;
  inviteExpiresAt?: number;
}

export interface PairingHostDescriptor {
  installationId?: string;
  machineName?: string;
}

export interface PairingOffer {
  v: number;
  endpoint: string;
  deviceToken: string;
  publicKeyB64: string;
  pairedDeviceId?: string;
  scope?: string;
  relay?: PairingRelay;
  hostDescriptor?: PairingHostDescriptor;
}

interface RawPairingOffer {
  v?: number;
  endpoint?: string;
  deviceToken?: string;
  publicKeyB64?: string;
  pairedDeviceId?: string;
  scope?: string;
  relay?: PairingRelay;
  hostDescriptor?: PairingHostDescriptor;
}

export function extractPairingCodeFromUrl(url: string): string | null {
  if (url.length > PAIRING_INPUT_MAX_CHARACTERS) {
    return null;
  }
  const trimmed = url.trim();
  const match = /^orca:\/\/([^/?#]*)([^?#]*)?/i.exec(trimmed);
  if (match === null) {
    return null;
  }
  const host = (match[1] ?? '').toLowerCase();
  const pathname = match[2] ?? '';
  if (host !== 'pair' || (pathname !== '' && pathname !== '/')) {
    return null;
  }
  const rest = trimmed.slice(match[0].length);
  const queryIndex = rest.indexOf('?');
  if (queryIndex !== -1) {
    const query = (rest.slice(queryIndex + 1).split('#')[0] ?? '');
    const code = queryParam(query, 'code');
    if (code !== null && code.length > 0) {
      return code;
    }
  }
  const hashIndex = rest.indexOf('#');
  if (hashIndex !== -1) {
    const hash = rest.slice(hashIndex + 1);
    return hash.length > 0 ? hash : null;
  }
  return null;
}

function queryParam(query: string, name: string): string | null {
  const pairs = query.split('&');
  for (let index = 0; index < pairs.length; index++) {
    const pair = pairs[index];
    const equalsIndex = pair.indexOf('=');
    const key = equalsIndex >= 0 ? pair.slice(0, equalsIndex) : pair;
    if (key === name) {
      const rawValue = equalsIndex >= 0 ? pair.slice(equalsIndex + 1) : '';
      try {
        return decodeURIComponent(rawValue);
      } catch {
        return rawValue;
      }
    }
  }
  return null;
}

function normalizeEndpoint(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  let endpoint = trimmed;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(endpoint)) {
    endpoint = `ws://${endpoint}`;
  }
  if (!endpoint.startsWith('ws://') && !endpoint.startsWith('wss://')) {
    return null;
  }
  return endpoint;
}

export function parsePairingCode(input: string): PairingOffer | null {
  if (input.length > PAIRING_INPUT_MAX_CHARACTERS) {
    return null;
  }
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    return null;
  }
  let code = trimmed;
  if (/^orca:\/\//i.test(trimmed)) {
    const extracted = extractPairingCodeFromUrl(trimmed);
    if (extracted === null) {
      return null;
    }
    code = extracted;
  }
  const bytes = decodeBase64Url(code);
  if (bytes === null) {
    return null;
  }
  let raw: RawPairingOffer;
  try {
    raw = JSON.parse(utf8Decode(bytes)) as RawPairingOffer;
  } catch {
    return null;
  }
  if (raw === null || typeof raw !== 'object') {
    return null;
  }
  if (raw.v !== 2) {
    return null;
  }
  if (typeof raw.endpoint !== 'string' || raw.endpoint.length === 0) {
    return null;
  }
  const endpoint = normalizeEndpoint(raw.endpoint);
  if (endpoint === null) {
    return null;
  }
  if (typeof raw.deviceToken !== 'string' || raw.deviceToken.length === 0) {
    return null;
  }
  if (typeof raw.publicKeyB64 !== 'string' || raw.publicKeyB64.length === 0) {
    return null;
  }
  const keyBytes = decodeCanonicalBase64(raw.publicKeyB64);
  if (keyBytes === null || keyBytes.length !== 32) {
    return null;
  }
  if (raw.scope !== undefined && raw.scope !== 'mobile' && raw.scope !== 'runtime') {
    return null;
  }
  if (raw.relay !== undefined && raw.scope === 'runtime') {
    return null;
  }
  const offer: PairingOffer = {
    v: 2,
    endpoint: endpoint,
    deviceToken: raw.deviceToken,
    publicKeyB64: raw.publicKeyB64
  };
  if (typeof raw.pairedDeviceId === 'string' && raw.pairedDeviceId.length > 0) {
    offer.pairedDeviceId = raw.pairedDeviceId;
  }
  if (raw.scope !== undefined) {
    offer.scope = raw.scope;
  }
  if (raw.relay !== undefined) {
    offer.relay = raw.relay;
  }
  if (raw.hostDescriptor !== undefined) {
    offer.hostDescriptor = raw.hostDescriptor;
  }
  return offer;
}

export function hostIdFromOffer(offer: PairingOffer): string {
  const keyBytes = decodeCanonicalBase64(offer.publicKeyB64);
  if (keyBytes === null) {
    return `host-${Date.now()}`;
  }
  const digits = '0123456789abcdef';
  let hex = '';
  for (let index = 0; index < 8; index++) {
    const value = keyBytes[index];
    hex += digits.charAt((value >> 4) & 0x0f);
    hex += digits.charAt(value & 0x0f);
  }
  return `host-${hex}`;
}
