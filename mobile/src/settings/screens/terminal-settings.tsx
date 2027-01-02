import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouteHandoff } from '../../navigation/route-handoff'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useShownHosts } from '../../account/computers/use-account-computers'
import type { HostProfile } from '../../host-catalog/host-profile'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import { MachineGlyph } from '../../home/MobileHomeDesktopRow'
import { useFocusedSettingsHostClients } from '../settings-host-client-connections'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { LIST_LEADING_INSET, ListRow } from '../../components/list/ListGroup'
import { PickerModal, type PickerOption } from '../../components/sheets/PickerModal'
import {
  readTerminalAutoRestoreFitMs,
  saveTerminalAutoRestoreFitMs,
  setTerminalAutoRestoreFitMsForHost,
  TerminalAutoRestoreFitUnsupportedError
} from '../../terminal/viewport/terminal-auto-restore-fit-state'
import { useTerminalFontSettings } from '../../terminal/preferences/use-terminal-font-settings'
import { useTerminalPredictiveEchoSettings } from '../../terminal/preferences/use-terminal-predictive-echo-settings'
import { useTerminalPredictiveEchoSettingsUi } from '../../terminal/preferences/settings/TerminalPredictiveEchoSettingsSection'
import {
  terminalFontLabel,
  terminalPointsLabel
} from '../../terminal/preferences/settings/TerminalFontSettings'
import { terminalFontPxForScale } from '../../terminal/preferences/terminal-text-scales'
import { Presence } from '../../components/motion/AutoHeight'
import { triggerError } from '../../platform/haptics/haptics'
import {
  SettingsEmptyRow,
  SettingsNote,
  SettingsScreen,
  SettingsSection
} from '../settings-screen-frame'

type RestoreValue = 'indefinite' | '60s' | '5m' | '30m'

function restoreAfterMinutes(t: Translate, count: number): string {
  return count === 1
    ? t('app.terminalSettings.restoreAfterMinutes_one', 'After {{count}} minute', { count })
    : t('app.terminalSettings.restoreAfterMinutes_other', 'After {{count}} minutes', { count })
}

function autoRestoreFitOptions(
  t: Translate
): (PickerOption<RestoreValue> & { ms: number | null })[] {
  return [
    {
      value: 'indefinite',
      label: t('app.terminalSettings.phoneSize', 'Never'),
      ms: null
    },
    { value: '60s', label: restoreAfterMinutes(t, 1), ms: 60_000 },
    { value: '5m', label: restoreAfterMinutes(t, 5), ms: 5 * 60_000 },
    { value: '30m', label: restoreAfterMinutes(t, 30), ms: 30 * 60_000 }
  ]
}

function valueFromMs(ms: number | null | undefined, t: Translate): RestoreValue {
  if (ms == null) {
    return 'indefinite'
  }
  const options = autoRestoreFitOptions(t)
  const exact = options.find((o) => o.ms === ms)
  if (exact) {
    return exact.value
  }
  // Snap custom/future/clamped server durations to nearest finite preset so picker agrees with autoRestoreSummary.
  let closest: (typeof options)[number] | null = null
  let bestDelta = Infinity
  for (const opt of options) {
    if (opt.ms == null) {
      continue
    }
    const delta = Math.abs(opt.ms - ms)
    if (delta < bestDelta) {
      bestDelta = delta
      closest = opt
    }
  }
  return closest ? closest.value : 'indefinite'
}

function autoRestoreSummary(ms: number | null | undefined, t: Translate): string {
  if (ms === undefined) {
    return '…'
  }
  if (ms === null) {
    return autoRestoreFitOptions(t)[0]!.label
  }
  const exact = autoRestoreFitOptions(t).find((o) => o.ms === ms)
  if (exact) {
    return exact.label
  }
  const count = Math.round(ms / 1000)
  return count === 1
    ? t('app.terminalSettings.restoreAfterSeconds_one', 'After {{count}}s', { count })
    : t('app.terminalSettings.restoreAfterSeconds_other', 'After {{count}}s', { count })
}

function HostFitRow({
  host,
  connected,
  offline,
  ms,
  onPress
}: {
  host: HostProfile
  connected: boolean
  offline: boolean
  ms: number | null | undefined
  onPress: () => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const display = useHostDisplay(host)
  // An offline computer can't take the choice, so it says so instead of opening a picker.
  return (
    <ListRow
      title={host.name}
      value={offline ? t('app.terminalSettings.offline', 'Offline') : autoRestoreSummary(ms, t)}
      leading={<MachineGlyph kind={display.machineKind} size={18} color={colors.textSecondary} />}
      picker={connected}
      onPress={connected ? onPress : undefined}
    />
  )
}

function HostThemeRow({
  host,
  onPress
}: {
  host: HostProfile
  onPress: () => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const display = useHostDisplay(host)
  return (
    <ListRow
      title={host.name}
      leading={<MachineGlyph kind={display.machineKind} size={18} color={colors.textSecondary} />}
      navigates
      onPress={onPress}
    />
  )
}

const NO_HOSTS: HostProfile[] = []

export default function TerminalSettingsScreen() {
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const hosts = useShownHosts() ?? NO_HOSTS
  const hostIds = useMemo(() => hosts.map((h) => h.id), [hosts])
  const { clients: hostClients, offline } = useFocusedSettingsHostClients(hostIds)
  const hostClientsById = useMemo(
    () =>
      new Map<string, RpcClient>(
        hostClients
          .filter((entry) => entry.state === 'connected')
          .map((entry) => [entry.hostId, entry.client])
      ),
    [hostClients]
  )

  // Keep host values/picker at screen root: row-nested PickerModal clips drawer backdrop to ScrollView content.
  const [hostMs, setHostMs] = useState<Record<string, number | null | undefined>>({})
  const [tooOld, setTooOld] = useState<Record<string, boolean>>({})
  const [pickerHostId, setPickerHostId] = useState<string | null>(null)
  // What was asked for when a save failed; the note goes once the row shows it after all.
  const [unsavedMs, setUnsavedMs] = useState<Record<string, number | null | undefined>>({})
  const latestPicks = useRef(new Map<string, number>())
  // What each computer last said, which a choice still on its way may not match.
  const confirmedMs = useRef(new Map<string, number | null>())

  const fontSettings = useTerminalFontSettings()
  const predictiveEchoSettings = useTerminalPredictiveEchoSettings()
  const predictiveEchoUi = useTerminalPredictiveEchoSettingsUi(predictiveEchoSettings)
  const fontValue = `${terminalFontLabel(fontSettings.fontStyle.font, t)}, ${terminalPointsLabel(
    terminalFontPxForScale(fontSettings.textScale),
    t
  )}`

  const readConfirmed = useCallback(async (hostId: string, client: RpcClient) => {
    const ms = await readTerminalAutoRestoreFitMs(client)
    confirmedMs.current.set(hostId, ms)
    return ms
  }, [])

  useEffect(() => {
    let cancelled = false
    for (const host of hosts) {
      const client = hostClientsById.get(host.id) ?? null
      if (!client) {
        continue
      }
      let unsupported = false
      void readConfirmed(host.id, client)
        .catch((error) => {
          unsupported = error instanceof TerminalAutoRestoreFitUnsupportedError
          return confirmedMs.current.get(host.id) ?? null
        })
        .then((value) => {
          if (!cancelled) {
            setTooOld((prev) =>
              (prev[host.id] ?? false) === unsupported ? prev : { ...prev, [host.id]: unsupported }
            )
            // Preserve object identity on repeated reconnect/status values to avoid rerendering every row.
            setHostMs((prev) => setTerminalAutoRestoreFitMsForHost(prev, host.id, value))
          }
        })
    }
    return () => {
      cancelled = true
    }
  }, [hosts, hostClientsById, readConfirmed])

  async function selectValue(hostId: string, value: RestoreValue) {
    const client = hostClientsById.get(hostId) ?? null
    const opt = autoRestoreFitOptions(t).find((o) => o.value === value)
    if (!opt) {
      return
    }
    const failed = () => {
      triggerError()
      setUnsavedMs((prev) => ({ ...prev, [hostId]: opt.ms }))
    }
    if (!client) {
      failed()
      return
    }
    const pick = (latestPicks.current.get(hostId) ?? 0) + 1
    latestPicks.current.set(hostId, pick)
    const isLatest = () => pick === latestPicks.current.get(hostId)
    const show = (ms: number | null | undefined) => {
      if (isLatest()) {
        setHostMs((prev) => setTerminalAutoRestoreFitMsForHost(prev, hostId, ms))
      }
    }
    setUnsavedMs((prev) => ({ ...prev, [hostId]: undefined }))
    show(opt.ms)
    try {
      const saved = await saveTerminalAutoRestoreFitMs(client, opt.ms)
      confirmedMs.current.set(hostId, saved)
      show(saved)
    } catch {
      // A lost reply may still have saved it.
      const current = await readConfirmed(hostId, client).catch(() =>
        confirmedMs.current.get(hostId)
      )
      show(current)
      if (isLatest() && current !== opt.ms) {
        failed()
      }
    }
  }

  const unsavedHosts = hosts.filter(
    ({ id }) => unsavedMs[id] !== undefined && unsavedMs[id] !== hostMs[id]
  )
  const pickerHost = pickerHostId ? hosts.find((h) => h.id === pickerHostId) : null

  return (
    <SettingsScreen
      title={t('app.terminalSettings.title', 'Terminal')}
      onBack={() => router.back()}
      overlays={
        <>
          <PickerModal<RestoreValue>
            visible={pickerHost != null}
            title={t('app.terminalSettings.leaveAppHeading', 'When you leave the app')}
            subtitle={pickerHost?.name}
            options={autoRestoreFitOptions(t)}
            selected={valueFromMs(pickerHost ? hostMs[pickerHost.id] : null, t)}
            onSelect={(v) => {
              if (pickerHost) {
                void selectValue(pickerHost.id, v)
              }
            }}
            onClose={() => setPickerHostId(null)}
          />
          {predictiveEchoUi.overlays}
        </>
      }
    >
      <SettingsSection first>
        <ListRow
          key="font"
          title={t('app.terminalSettings.fontAndSize', 'Font and size')}
          value={fontValue}
          navigates
          onPress={() => router.push('/terminal-font-settings')}
        />
        <ListRow
          key="keys"
          title={t('app.terminalSettings.keyRow', 'Key row')}
          navigates
          onPress={() => router.push('/terminal-keys')}
        />
      </SettingsSection>

      {hosts.length > 0 ? (
        <SettingsSection
          title={t('app.terminalSettings.themeHeading', 'Theme on your computers')}
          separatorInset={LIST_LEADING_INSET}
          footer={t(
            'app.terminalSettings.themeFooter',
            'Each computer’s terminal theme applies on every device that shows its terminals.'
          )}
        >
          {hosts.map((host) => (
            <HostThemeRow
              key={host.id}
              host={host}
              onPress={() =>
                router.push({ pathname: '/host-terminal-theme', params: { hostId: host.id } })
              }
            />
          ))}
        </SettingsSection>
      ) : null}

      {predictiveEchoUi.section}

      <SettingsSection
        title={t('app.terminalSettings.leaveAppHeading', 'When you leave the app')}
        separatorInset={LIST_LEADING_INSET}
        footer={
          <>
            {hosts.length > 0 ? (
              <SettingsNote>
                {t(
                  'app.terminalSettings.leaveAppFooter',
                  'When terminals go back to your computer’s size. “Never” keeps the phone size.'
                )}
              </SettingsNote>
            ) : null}
            <Presence>
              {unsavedHosts.length === 0
                ? null
                : unsavedHosts.map(({ id, name }) => (
                    <SettingsNote key={id} error>
                      {t(
                        'app.terminalSettings.leaveAppSaveFailed',
                        'Your choice for {{name}} wasn’t saved. Try again.',
                        { name }
                      )}
                    </SettingsNote>
                  ))}
            </Presence>
          </>
        }
      >
        {hosts.length === 0 ? (
          <SettingsEmptyRow key="empty">
            {t('app.terminalSettings.noComputers', 'No computers paired yet.')}
          </SettingsEmptyRow>
        ) : (
          hosts.map((host) =>
            tooOld[host.id] && hostClientsById.has(host.id) ? (
              <HostUpdateNotice
                key={host.id}
                variant="row"
                hostId={host.id}
                hostName={host.name}
                feature={t(
                  'app.terminalSettings.leaveAppNeedsNewerOrca',
                  'Changing this needs a newer version.'
                )}
              />
            ) : (
              <HostFitRow
                key={host.id}
                host={host}
                connected={hostClientsById.has(host.id)}
                offline={offline.has(host.id)}
                ms={hostMs[host.id]}
                onPress={() => setPickerHostId(host.id)}
              />
            )
          )
        )}
      </SettingsSection>
    </SettingsScreen>
  )
}
