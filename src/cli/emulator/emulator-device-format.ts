type EmulatorDeviceRow = {
  backend?: 'ios' | 'android'
  id?: string
  name?: string
  ownerHost?: string
  detail?: string
  availabilityError?: string
  isAvailable?: boolean
  state?: string
}

export function formatEmulatorDevices(value: unknown): string {
  const devices = Array.isArray(value) ? (value as EmulatorDeviceRow[]) : []
  if (devices.length === 0) {
    return 'No emulator devices found.'
  }
  return devices
    .map((device) => {
      const platform = device.backend === 'android' ? 'Android' : 'iOS'
      const location =
        device.detail === 'shared' ? ` · shared from ${device.ownerHost ?? 'paired host'}` : ''
      const reason =
        device.isAvailable === false ? ` · ${device.availabilityError || 'Unavailable'}` : ''
      return `${platform.padEnd(8)} ${(device.state ?? '').padEnd(9)} ${device.name ?? ''}  (${device.id ?? ''})${location}${reason}`
    })
    .join('\n')
}
