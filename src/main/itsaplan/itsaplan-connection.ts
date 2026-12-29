import type {
  ItsaplanConnectionStatus,
  ItsaplanResult,
  ItsaplanViewer
} from '#shared/itsaplan/itsaplan-types'
import {
  isCurrentItsaplanConnection,
  ItsaplanApiError,
  itsaplanConnectionGeneration,
  verifyItsaplanKey,
  type ItsaplanConnection
} from './client'
import {
  clearItsaplanInstance,
  getItsaplanCredentialError,
  getItsaplanCredentialProtection,
  itsaplanInstanceIdForApiUrl,
  readItsaplanApiKey,
  readItsaplanInstance,
  saveItsaplanInstance
} from './instance-credential-store'
import { detectItsaplanApiUrl, normalizeItsaplanAppUrl } from './instance-url'
import { clearItsaplanProjectCaches } from './itsaplan-project-queries'

let cachedViewer: { instanceId: string; viewer: ItsaplanViewer } | null = null

// Runs before and after the stored connection changes, so no overlapping read is trusted.
function invalidateConnectionReads(): void {
  clearItsaplanProjectCaches()
  cachedViewer = null
}

export function itsaplanDetectApiUrl(args: { appUrl: string }) {
  return detectItsaplanApiUrl(args.appUrl)
}

export async function itsaplanConnect(args: {
  appUrl: string
  apiUrl?: string
  apiKey: string
}): Promise<ItsaplanResult<{ viewer: ItsaplanViewer }>> {
  const appUrl = normalizeItsaplanAppUrl(args.appUrl)
  if (!appUrl) {
    return { ok: false, error: 'invalidUrl', message: 'Enter a valid http(s) address.' }
  }
  let apiUrl: string
  if (args.apiUrl?.trim()) {
    const normalized = normalizeItsaplanAppUrl(args.apiUrl)
    if (!normalized) {
      return { ok: false, error: 'invalidUrl', message: 'Enter a valid API address.' }
    }
    apiUrl = normalized
  } else {
    const detected = await detectItsaplanApiUrl(appUrl)
    if (!detected.ok) {
      return detected
    }
    apiUrl = detected.apiUrl
  }
  const apiKey = args.apiKey.trim()
  const verified = await verifyItsaplanKey(apiUrl, apiKey)
  if (!verified.ok) {
    return verified
  }
  const instance = { id: itsaplanInstanceIdForApiUrl(apiUrl), appUrl, apiUrl }
  invalidateConnectionReads()
  await saveItsaplanInstance(instance, apiKey)
  invalidateConnectionReads()
  cachedViewer = { instanceId: instance.id, viewer: verified.viewer }
  return verified
}

export async function itsaplanDisconnect(): Promise<void> {
  invalidateConnectionReads()
  await clearItsaplanInstance()
  invalidateConnectionReads()
}

export async function itsaplanTestConnection(): Promise<
  ItsaplanResult<{ viewer: ItsaplanViewer }>
> {
  const generation = itsaplanConnectionGeneration()
  const instance = await readItsaplanInstance()
  if (!instance) {
    return { ok: false, error: 'notConnected', message: 'It’s a Plan is not connected.' }
  }
  let apiKey: string | null = null
  try {
    apiKey = await readItsaplanApiKey(instance.id)
  } catch {}
  if (!apiKey) {
    return { ok: false, error: 'invalidApiKey', message: 'API key invalid, reconnect.' }
  }
  return verifyViewer({ instance, apiKey, generation })
}

async function verifyViewer(
  connection: ItsaplanConnection
): Promise<ItsaplanResult<{ viewer: ItsaplanViewer }>> {
  const { instance, apiKey } = connection
  const result = await verifyItsaplanKey(instance.apiUrl, apiKey)
  if (result.ok && isCurrentItsaplanConnection(connection)) {
    cachedViewer = { instanceId: instance.id, viewer: result.viewer }
  }
  return result
}

async function resolveViewer(): Promise<ItsaplanResult<{ viewer: ItsaplanViewer }>> {
  const instance = await readItsaplanInstance()
  if (instance && cachedViewer?.instanceId === instance.id) {
    return { ok: true, viewer: cachedViewer.viewer }
  }
  return itsaplanTestConnection()
}

export async function itsaplanGetViewer(): Promise<ItsaplanViewer | null> {
  const result = await resolveViewer()
  return result.ok ? result.viewer : null
}

/** The viewer id behind the "me" assignee filter; keeps the real failure code. */
export async function itsaplanRequireViewerId(connection: ItsaplanConnection): Promise<string> {
  if (
    isCurrentItsaplanConnection(connection) &&
    cachedViewer?.instanceId === connection.instance.id
  ) {
    return cachedViewer.viewer.id
  }
  const result = await verifyViewer(connection)
  if (!result.ok) {
    throw new ItsaplanApiError(result.error, null, result.message)
  }
  return result.viewer.id
}

const MAX_STATUS_READS = 3

export async function itsaplanStatus(): Promise<ItsaplanConnectionStatus> {
  for (let read = 1; ; read += 1) {
    const generation = itsaplanConnectionGeneration()
    const status = await readStatusOnce()
    // A reconnect midway could pair one account's instance with another's viewer.
    if (generation === itsaplanConnectionGeneration() || read === MAX_STATUS_READS) {
      return status
    }
  }
}

async function readStatusOnce(): Promise<ItsaplanConnectionStatus> {
  const instance = await readItsaplanInstance()
  const credentialError = await getItsaplanCredentialError()
  if (!instance) {
    return {
      connected: false,
      viewer: null,
      instance: null,
      ...(credentialError ? { credentialError } : {})
    }
  }
  return {
    connected: true,
    viewer: await itsaplanGetViewer(),
    instance,
    ...(credentialError ? { credentialError } : {}),
    credentialProtection: await getItsaplanCredentialProtection()
  }
}
