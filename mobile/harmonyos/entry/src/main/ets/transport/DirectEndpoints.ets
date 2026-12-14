import { url } from '@kit.ArkTS';
import { isDirectEndpoint } from './RelayProtocol';
import { RpcSuccess, SpikeRpcClient } from './SpikeRpcClient';

export function directAlternatives(primary: string, values: Object | undefined): string[] {
  if (!Array.isArray(values) || values.length > 64) { return []; }
  let tailnet: string[] = [];
  let lan: string[] = [];
  let seen = new Set<string>();
  if (!isDirectEndpoint(primary)) { return []; }
  let original = new url.URL(primary);
  seen.add(original.href);
  for (let value of values as Object[]) {
    if (typeof value !== 'string' || !isDirectEndpoint(value)) { continue; }
    let candidate = new url.URL(value);
    if (seen.has(candidate.href) || (original.protocol === 'wss:' && candidate.protocol !== 'wss:')) { continue; }
    let host = candidate.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    let isTailnet = /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(host)
      || host.startsWith('fd7a:115c:a1e0:') || host.endsWith('.ts.net');
    let isLan = /^(?:10\.\d+|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+$/.test(host)
      || (/^f[cd][a-f0-9]{2}:/.test(host));
    if (!isTailnet && !isLan) { continue; }
    seen.add(candidate.href);
    (isTailnet ? tailnet : lan).push(value);
  }
  return tailnet.concat(lan);
}

export async function readDirectAlternatives(client: SpikeRpcClient, primary: string): Promise<string[] | null> {
  try {
    let reply = await client.request('pairing.getDirectEndpoints', '{}', 2500);
    if (!(reply instanceof RpcSuccess)) { return null; }
    let result = JSON.parse(reply.result) as Record<string, Object>;
    let values = result['endpoints'];
    if (result['v'] !== 1 || !Array.isArray(values) || values.length > 64
      || !(values as Object[]).every((item: Object): boolean => typeof item === 'string' && isDirectEndpoint(item))) { return null; }
    return directAlternatives(primary, values);
  } catch (e) { return null; }
}
