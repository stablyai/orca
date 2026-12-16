// The shell carries authenticated RPC; keep device keys and pairing-keychain imports outside the page.
export type PendingMobileDeviceKeyRecord = {
  v: 1
  state: 'pending'
  publicKeyB64: string
  secretKeyB64: string
}

export type ActiveMobileDeviceKeyRecord = {
  v: 1
  state: 'active'
  publicKeyB64: string
  secretKeyB64: string
  deviceId: string
}

export type MobileDeviceKeyRecord = PendingMobileDeviceKeyRecord | ActiveMobileDeviceKeyRecord

export function hasLoadedHostDeviceKey(_hostId: string): boolean {
  return true
}

export function onHostDeviceKeyMutated(_listener: (hostId: string) => void): () => void {
  return () => {}
}

export function peekActiveHostDeviceKey(_hostId: string): ActiveMobileDeviceKeyRecord | null {
  return null
}

export function readHostDeviceKey(_hostId: string): Promise<MobileDeviceKeyRecord | null> {
  return Promise.resolve(null)
}

export function readActiveHostDeviceKey(
  _hostId: string
): Promise<ActiveMobileDeviceKeyRecord | null> {
  return Promise.resolve(null)
}

export function getOrCreatePendingHostDeviceKey(
  _hostId: string
): Promise<MobileDeviceKeyRecord | null> {
  return Promise.resolve(null)
}

export function activateHostDeviceKey(
  _hostId: string,
  record: Pick<MobileDeviceKeyRecord, 'publicKeyB64' | 'secretKeyB64'>,
  deviceId: string
): Promise<ActiveMobileDeviceKeyRecord> {
  return Promise.resolve({
    v: 1,
    state: 'active',
    publicKeyB64: record.publicKeyB64,
    secretKeyB64: record.secretKeyB64,
    deviceId
  })
}

export function deleteHostDeviceKey(_hostId: string): Promise<void> {
  return Promise.resolve()
}

export function evictHostDeviceKeyCache(_hostId?: string): void {}
