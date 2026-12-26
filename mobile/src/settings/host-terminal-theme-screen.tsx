import { useEffect, useMemo, useRef, useState } from 'react'
import { ListRow } from '../components/list/ListGroup'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { PickerModal, type PickerOption } from '../components/sheets/PickerModal'
import { loadHosts, peekHosts } from '../host-catalog/host-store'
import type { HostProfile } from '../host-catalog/host-profile'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { isRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import { useFocusedSettingsHostClients } from './settings-host-client-connections'
import {
  SettingsEmptyRow,
  SettingsNote,
  SettingsScreen,
  SettingsSection
} from './settings-screen-frame'
import {
  terminalThemeChoices,
  type HostTerminalThemeKey,
  type HostTerminalThemeSettings
} from './host-terminal-theme-model'
import { hostTerminalThemeRead, hostTerminalThemeWrite } from './host-terminal-theme-operations'
import { TerminalThemeSwatch } from './terminal-theme-swatch'

type ThemeSlot = 'terminalThemeDark' | 'terminalThemeLight'

function themeOptions(current: string | undefined): PickerOption<string>[] {
  return terminalThemeChoices(current).map((choice) => ({
    value: choice.name,
    label: choice.name,
    renderIcon: () => (
      <TerminalThemeSwatch background={choice.background} foreground={choice.foreground} />
    )
  }))
}

function themeSwatch(name: string) {
  const choice = terminalThemeChoices(name).find((candidate) => candidate.name === name)
  return <TerminalThemeSwatch background={choice?.background} foreground={choice?.foreground} />
}

// Resolves null when the read fails, so a failure never reads as an outdated computer.
async function readSettings(client: RpcClient): Promise<HostTerminalThemeSettings | null> {
  try {
    const verdict = hostTerminalThemeRead.interpret(await hostTerminalThemeRead.request(client))
    return verdict.accepted ? (verdict.value ?? {}) : null
  } catch {
    return null
  }
}

/** Terminal themes a computer keeps for its own terminals; each row shows only when that computer accepts it. */
export default function HostTerminalThemeScreen({
  hostId,
  onBack
}: {
  hostId: string
  onBack: () => void
}) {
  const t = useMobileTranslation()
  const [host, setHost] = useState<HostProfile | undefined>(() =>
    peekHosts()?.find((candidate) => candidate.id === hostId)
  )
  useEffect(() => {
    void loadHosts().then((hosts) => setHost(hosts.find((candidate) => candidate.id === hostId)))
  }, [hostId])
  const hostIds = useMemo(() => [hostId], [hostId])
  const { clients } = useFocusedSettingsHostClients(hostIds)
  const entry = clients.find((candidate) => candidate.hostId === hostId)
  const client: RpcClient | null = entry?.state === 'connected' ? entry.client : null

  const [settings, setSettings] = useState<HostTerminalThemeSettings | null>(null)
  const [readFailed, setReadFailed] = useState(false)
  const [readAttempt, setReadAttempt] = useState(0)
  const [writeFailure, setWriteFailure] = useState<'refused' | 'unconfirmed' | null>(null)
  const [writing, setWriting] = useState(false)
  // One theme write at a time, so a refused write never rolls back over a later one.
  const writingRef = useRef(false)
  const writesStarted = useRef(0)
  const [pickerSlot, setPickerSlot] = useState<ThemeSlot | null>(null)

  useEffect(() => {
    if (!client) {
      setPickerSlot(null)
      return
    }
    let cancelled = false
    const writesAtStart = writesStarted.current
    setReadFailed(false)
    void readSettings(client).then((value) => {
      // A write that started after this read owns the newer state.
      if (cancelled || writesAtStart !== writesStarted.current) {
        return
      }
      if (value) {
        setSettings(value)
        // The host's current values resolve an earlier unconfirmed write.
        setWriteFailure((failure) => (failure === 'unconfirmed' ? null : failure))
      } else {
        setReadFailed(true)
      }
    })
    return () => {
      cancelled = true
    }
  }, [client, readAttempt])

  async function write<K extends HostTerminalThemeKey>(
    key: K,
    value: NonNullable<HostTerminalThemeSettings[K]>
  ) {
    if (!client || !settings || writingRef.current) {
      return
    }
    writingRef.current = true
    writesStarted.current += 1
    setWriting(true)
    const previous = settings
    setWriteFailure(null)
    setSettings({ ...settings, [key]: value })
    try {
      const reply = await hostTerminalThemeWrite.request(client, { [key]: value })
      const verdict = hostTerminalThemeWrite.interpret(reply)
      if (!verdict.accepted || !verdict.value) {
        throw new Error('refused')
      }
      setSettings(verdict.value)
    } catch (error) {
      if (!isRpcDeliveryUnknown(error)) {
        setSettings(previous)
        setWriteFailure('refused')
      } else {
        // The computer may have saved the change; show what it holds now.
        const current = await readSettings(client)
        if (current) {
          setSettings(current)
          setWriteFailure(current[key] === value ? null : 'refused')
        } else {
          setWriteFailure('unconfirmed')
        }
      }
    } finally {
      writingRef.current = false
      setWriting(false)
    }
  }

  const title = t('settings.hostTerminalTheme.title', 'Terminal on {{name}}', {
    name: host?.name ?? t('settings.hostTerminalTheme.thisComputer', 'this computer')
  })
  const dark = settings?.terminalThemeDark
  const separateLight = settings?.terminalUseSeparateLightTheme
  // The light theme only applies while the computer keeps a separate one; otherwise light mode uses the dark theme.
  const light = separateLight === false ? undefined : settings?.terminalThemeLight
  const empty =
    settings !== null && dark === undefined && light === undefined && separateLight === undefined
  const pickerValue = pickerSlot ? settings?.[pickerSlot] : undefined
  const darkTitle = t('settings.hostTerminalTheme.darkTitle', 'Dark theme')
  const lightTitle = t('settings.hostTerminalTheme.lightTitle', 'Light theme')
  const separateTitle = t('settings.hostTerminalTheme.separateLightTitle', 'Separate light theme')

  return (
    <SettingsScreen
      title={title}
      onBack={onBack}
      overlays={
        <PickerModal<string>
          visible={client !== null && pickerSlot !== null && pickerValue !== undefined}
          title={pickerSlot === 'terminalThemeLight' ? lightTitle : darkTitle}
          subtitle={host?.name}
          options={themeOptions(pickerValue)}
          selected={pickerValue ?? ''}
          searchable
          onSelect={(value) => {
            if (pickerSlot) {
              void write(pickerSlot, value)
            }
          }}
          onClose={() => setPickerSlot(null)}
        />
      }
    >
      {client && readFailed ? (
        <SettingsSection first>
          <SettingsEmptyRow>
            {t(
              'settings.hostTerminalTheme.readFailed',
              'Couldn’t load this computer’s terminal theme.'
            )}
          </SettingsEmptyRow>
          <ListRow
            title={t('common.retry', 'Retry')}
            accent
            onPress={() => setReadAttempt((attempt) => attempt + 1)}
            testID="host-terminal-theme-retry"
          />
        </SettingsSection>
      ) : !client || settings === null ? (
        <SettingsSection first>
          <SettingsEmptyRow>
            {client
              ? t('settings.hostTerminalTheme.loading', 'Loading…')
              : t(
                  'settings.hostTerminalTheme.offline',
                  'Connect to this computer to change its terminal theme.'
                )}
          </SettingsEmptyRow>
        </SettingsSection>
      ) : empty ? (
        <SettingsSection first>
          <SettingsEmptyRow>
            {t(
              'settings.hostTerminalTheme.unsupported',
              'Update Orca on this computer to change its terminal theme here.'
            )}
          </SettingsEmptyRow>
        </SettingsSection>
      ) : (
        <>
          <SettingsSection
            first
            footer={t(
              'settings.hostTerminalTheme.footer',
              'Your phone draws this computer’s terminals in its theme, following the computer’s dark or light mode.'
            )}
          >
            {dark !== undefined ? (
              <ListRow
                title={darkTitle}
                value={dark}
                valueIcon={themeSwatch(dark)}
                picker
                disabled={writing}
                onPress={() => setPickerSlot('terminalThemeDark')}
                testID="host-terminal-theme-dark"
              />
            ) : null}
            {separateLight !== undefined ? (
              <ListRow
                title={separateTitle}
                accessory={
                  <MobileSwitch
                    accessibilityLabel={separateTitle}
                    value={separateLight}
                    disabled={writing}
                    onValueChange={(next) => void write('terminalUseSeparateLightTheme', next)}
                    testID="host-terminal-theme-separate-light"
                  />
                }
              />
            ) : null}
            {light !== undefined ? (
              <ListRow
                title={lightTitle}
                value={light}
                valueIcon={themeSwatch(light)}
                picker
                disabled={writing}
                onPress={() => setPickerSlot('terminalThemeLight')}
                testID="host-terminal-theme-light"
              />
            ) : null}
          </SettingsSection>
          {writeFailure ? (
            <SettingsNote error>
              {writeFailure === 'refused'
                ? t(
                    'settings.hostTerminalTheme.writeFailed',
                    'This computer didn’t save the change. Try again.'
                  )
                : t(
                    'settings.hostTerminalTheme.writeUnconfirmed',
                    'Couldn’t confirm this computer saved the change. Reopen this screen to check.'
                  )}
            </SettingsNote>
          ) : null}
        </>
      )}
    </SettingsScreen>
  )
}
