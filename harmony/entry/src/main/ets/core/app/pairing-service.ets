import { RpcClient } from '../transport/rpc-client';
import { JsonObject, RpcResponse } from '../transport/rpc-types';
import { hostIdFromOffer, PairingOffer, parsePairingCode } from '../protocol/pairing';
import { HostStore } from '../storage/host-store';
import {
  endpointHostLabel,
  HostProfile,
  HostStatusSummary,
  MIN_COMPATIBLE_DESKTOP_VERSION,
  MOBILE_PROTOCOL_VERSION
} from '../model/host';

export interface PairingOutcome {
  ok: boolean;
  message: string;
  host?: HostProfile;
}

function readString(value: Object | undefined): string | null {
  if (typeof value === 'string') {
    return value as string;
  }
  return null;
}

function readNumber(value: Object | undefined): number | null {
  if (typeof value === 'number') {
    return value as number;
  }
  return null;
}

function readStringArray(value: Object | undefined): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const items = value as Object[];
  const result: string[] = [];
  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    if (typeof item === 'string') {
      result.push(item as string);
    }
  }
  return result;
}

export function readHostStatus(result: Object | undefined): HostStatusSummary | null {
  if (result === undefined || result === null || typeof result !== 'object') {
    return null;
  }
  const map = result as JsonObject;
  const protocolVersion = readNumber(map['protocolVersion']);
  if (protocolVersion === null) {
    return null;
  }
  const minCompatible = readNumber(map['minCompatibleMobileVersion']);
  const appVersion = readString(map['appVersion']);
  const machineName = readString(map['machineName']);
  let installationId = '';
  const descriptor = map['hostDescriptor'];
  if (descriptor !== undefined && descriptor !== null && typeof descriptor === 'object') {
    const descriptorMap = descriptor as JsonObject;
    const idValue = readString(descriptorMap['installationId']);
    if (idValue !== null) {
      installationId = idValue;
    }
  }
  return {
    protocolVersion: protocolVersion,
    minCompatibleMobileVersion: minCompatible !== null ? minCompatible : 0,
    appVersion: appVersion !== null ? appVersion : '',
    machineName: machineName !== null ? machineName : '',
    capabilities: readStringArray(map['capabilities']),
    installationId: installationId
  };
}

function failureMessage(response: RpcResponse): string {
  if (response.error !== undefined) {
    if (response.error.code === 'unauthorized') {
      return '配对码无效或已被桌面端撤销，请在桌面端重新生成配对码。';
    }
    if (response.error.code === 'method_not_found') {
      return '桌面端版本过旧，不支持移动设备连接。请更新桌面端 Orca。';
    }
    return `连接失败：${response.error.code} ${response.error.message}`;
  }
  return '连接失败：桌面端返回了无法识别的响应。';
}

export async function pairHostWithCode(rawCode: string): Promise<PairingOutcome> {
  const offer = parsePairingCode(rawCode);
  if (offer === null) {
    return { ok: false, message: '无法识别配对码。请粘贴桌面端 Settings → Mobile 中的配对链接或二维码内容。' };
  }
  return pairHostWithOffer(offer);
}

export async function pairHostWithOffer(offer: PairingOffer): Promise<PairingOutcome> {
  const hostId = hostIdFromOffer(offer);
  const client = new RpcClient(hostId, offer.endpoint, offer.deviceToken, offer.publicKeyB64);
  try {
    client.connect();
    const statusReply = await client.request('status.get', undefined, { timeoutMs: 12000 });
    if (!statusReply.ok) {
      return { ok: false, message: failureMessage(statusReply) };
    }
    const status = readHostStatus(statusReply.result);
    if (status === null) {
      return { ok: false, message: '桌面端返回了无法识别的状态信息。' };
    }
    if (status.protocolVersion < MIN_COMPATIBLE_DESKTOP_VERSION) {
      return {
        ok: false,
        message: `桌面端协议版本过旧（${status.protocolVersion}），请更新桌面端 Orca。`
      };
    }
    if (MOBILE_PROTOCOL_VERSION < status.minCompatibleMobileVersion) {
      return {
        ok: false,
        message: '此桌面端需要更新版本的 Orca Harmony 应用。'
      };
    }
    const existing = HostStore.get(hostId);
    const now = Date.now();
    const host: HostProfile = {
      id: hostId,
      name: status.machineName.length > 0 ? status.machineName : endpointHostLabel(offer.endpoint),
      endpoint: offer.endpoint,
      publicKeyB64: offer.publicKeyB64,
      lastConnected: now,
      createdAt: existing !== null ? existing.createdAt : now
    };
    if (offer.pairedDeviceId !== undefined) {
      host.pairedDeviceId = offer.pairedDeviceId;
    }
    if (status.installationId.length > 0) {
      host.installationId = status.installationId;
    }
    if (status.appVersion.length > 0) {
      host.appVersion = status.appVersion;
    }
    if (!HostStore.saveHost(host, offer.deviceToken)) {
      return {
        ok: false,
        message: '已连接到桌面端，但无法安全保存设备凭据（Asset Store 不可用）。'
      };
    }
    return {
      ok: true,
      message: offer.relay !== undefined
        ? '配对成功（当前版本使用直连地址；Relay 将在后续版本支持）。'
        : '配对成功。',
      host: host
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, message: `无法连接到桌面端：${detail}` };
  } finally {
    client.close();
  }
}
