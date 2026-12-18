import { useEffect, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'

export function AndroidDeviceShare({ device }: { device: string }) {
  const environments = useAppStoreKey('runtimeEnvironments')
  const [selected, setSelected] = useState('')
  const [shared, setShared] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const hub = selected || environments[0]?.id
  useEffect(() => {
    let active = true
    const refresh = () => {
      void window.api.emulator
        .deviceShare({ device, action: 'status' })
        .then((value) => {
          if (active) {
            setShared(value)
          }
        })
        .catch(() => {})
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      active = false
      window.removeEventListener('focus', refresh)
    }
  }, [device])
  async function toggle() {
    setBusy(true)
    setError('')
    try {
      setShared(
        await window.api.emulator.deviceShare({
          device,
          action: shared ? 'stop' : 'start',
          environment: hub,
          name: 'Shared Android device'
        })
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Device sharing failed.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2 text-xs">
      <label>
        Share with{' '}
        <select
          aria-label="Paired server"
          disabled={busy || !!shared}
          value={shared || hub || ''}
          onChange={(event) => setSelected(event.target.value)}
        >
          {environments.map((env) => (
            <option key={env.id} value={env.id}>
              {env.name}
            </option>
          ))}
        </select>
      </label>
      <button
        className="rounded border px-2 py-1"
        disabled={busy || (!shared && !hub)}
        onClick={() => void toggle()}
      >
        {shared ? 'Stop sharing' : 'Share device'}
      </button>
      {!hub && <span>Pair a host in Settings → Remote Orca Servers.</span>}
      {error && <span role="alert">{error}</span>}
    </div>
  )
}
