import { useTranslate } from '@/i18n/use-translate'
import { useEffect, useRef, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'

export function AndroidDeviceShare({
  device,
  name,
  backend
}: {
  device: string
  name: string
  backend?: 'ios' | 'android'
}) {
  const t = useTranslate()
  const environments = useAppStoreKey('runtimeEnvironments')
  const [selected, setSelected] = useState('')
  const [shared, setShared] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef(false)
  const revision = useRef(0)
  const hub = selected || environments[0]?.id
  useEffect(() => {
    let active = true
    const refresh = () => {
      const current = revision.current
      void window.api.emulator
        .deviceShare({ device, action: 'status' })
        .then((value) => {
          if (active && !pending.current && current === revision.current) {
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
    if (pending.current) {
      return
    }
    pending.current = true
    revision.current++
    setBusy(true)
    setError('')
    try {
      setShared(
        await window.api.emulator.deviceShare({
          device,
          action: shared ? 'stop' : 'start',
          backend,
          environment: hub,
          name
        })
      )
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : t('emulator.share.failure', 'Device sharing failed.')
      )
    }
    revision.current++
    pending.current = false
    setBusy(false)
  }
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2 text-xs">
      <label>
        {t('emulator.share.with', 'Share with')}{' '}
        <select
          aria-label={t('emulator.share.server', 'Paired server')}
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
        {shared
          ? t('emulator.share.stop', 'Stop sharing')
          : t('emulator.share.start', 'Share device')}
      </button>
      {!hub && (
        <span>{t('emulator.share.pair', 'Pair a host in Settings → Remote Orca Servers.')}</span>
      )}
      {error && <span role="alert">{error}</span>}
    </div>
  )
}
