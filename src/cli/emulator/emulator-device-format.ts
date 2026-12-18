type EmulatorDeviceRow = {
  backend?: 'ios' | 'android'
  id?: string
  name?: string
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
      return `${platform.padEnd(8)} ${(device.state ?? '').padEnd(9)} ${device.name ?? ''}  (${device.id ?? ''})`
    })
    .join('\n')
}
