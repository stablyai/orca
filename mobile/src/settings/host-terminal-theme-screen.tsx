import { useEffect, useMemo, useState } from 'react'
import { ListRow } from '../components/list/ListGroup'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { PickerModal, type PickerOption } from '../components/sheets/PickerModal'
import { loadHosts, peekHosts } from '../host-catalog/host-store'
import type { HostProfile } from '../host-catalog/host-profile'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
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
  const [failed, setFailed] = useState(false)
  const [pickerSlot, setPickerSlot] = useState<ThemeSlot | null>(null)

  useEffect(() => {
    if (!client) {
      return
    }
    let cancelled = false
    void hostTerminalThemeRead
      .request(client)
      .then((reply) => {
        const verdict = hostTerminalThemeRead.interpret(reply)
        if (!cancelled) {
          setSettings(verdict.accepted ? (verdict.value ?? {}) : {})
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSettings((current) => current ?? {})
        }
      })
    return () => {
      cancelled = true
    }
  }, [client])

  async function write<K extends HostTerminalThemeKey>(
    key: K,
    value: NonNullable<HostTerminalThemeSettings[K]>
  ) {
    if (!client || !settings) {
      return
    }
    const previous = settings
    setFailed(false)
    setSettings({ ...settings, [key]: value })
    try {
      const reply = await hostTerminalThemeWrite.request(client, { [key]: value })
      const verdict = hostTerminalThemeWrite.interpret(reply)
      if (!verdict.accepted || !verdict.value) {
        throw new Error('refused')
      }
      setSettings(verdict.value)
    } catch {
      setSettings(previous)
      setFailed(true)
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
          visible={pickerSlot !== null && pickerValue !== undefined}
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
      {!client || settings === null ? (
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
                onPress={() => setPickerSlot('terminalThemeLight')}
                testID="host-terminal-theme-light"
              />
            ) : null}
          </SettingsSection>
          {failed ? (
            <SettingsNote error>
              {t(
                'settings.hostTerminalTheme.writeFailed',
                'This computer didn’t save the change. Try again.'
              )}
            </SettingsNote>
          ) : null}
        </>
      )}
    </SettingsScreen>
  )
}
