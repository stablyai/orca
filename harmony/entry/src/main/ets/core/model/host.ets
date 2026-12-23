export interface HostProfile {
  id: string;
  name: string;
  endpoint: string;
  publicKeyB64: string;
  pairedDeviceId?: string;
  lastConnected: number;
  createdAt: number;
  installationId?: string;
  appVersion?: string;
}

export interface HostStatusSummary {
  protocolVersion: number;
  minCompatibleMobileVersion: number;
  appVersion: string;
  machineName: string;
  capabilities: string[];
  installationId: string;
}

export const MOBILE_PROTOCOL_VERSION = 3;
export const MIN_COMPATIBLE_DESKTOP_VERSION = 2;
export const MOBILE_WEB_BUNDLE_CAPABILITY = 'mobileWeb.bundle.v1';
export const PAIRING_TICKET_EXCHANGE_CAPABILITY = 'pairing.ticket-exchange.v1';

export function endpointHostLabel(endpoint: string): string {
  let value = endpoint;
  const schemeIndex = value.indexOf('://');
  if (schemeIndex >= 0) {
    value = value.slice(schemeIndex + 3);
  }
  const slashIndex = value.indexOf('/');
  if (slashIndex >= 0) {
    value = value.slice(0, slashIndex);
  }
  const colonIndex = value.indexOf(':');
  if (colonIndex >= 0) {
    value = value.slice(0, colonIndex);
  }
  return value.length > 0 ? value : 'Orca Host';
}
