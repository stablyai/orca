import { useEffect, useEffectEvent } from 'react'
import { toast } from 'sonner'
import { QUIBO_FACTORY_PLUGIN_KEY } from '@/components/factory-page/quibo-factory-view'
import { useTranslate } from '@/i18n/use-translate'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { usePluginStatusBarOverrides } from '@/store/plugins/status-bar/plugin-status-bar-items'
import type { QuiboSectionId } from './quibo-shell-types'
import type { QuiboSettingsWindowState } from './use-quibo-settings-window'
import type { QuiboShellState } from './use-quibo-shell-state'
import { useQuiboTextFieldShortcuts } from './use-quibo-text-field-shortcuts'

const SECTION_COMMANDS: Readonly<Record<string, QuiboSectionId>> = {
  'go-to-tasks': 'tasks',
  'go-to-agents': 'agents',
  'go-to-pipeline': 'factory',
  'go-to-apps': 'apps'
}

/** Runs the Factory plugin's window commands, which its `shell-commands.mjs` sends as `<id>@<time>`. */
export function useQuiboShellCommands(
  state: QuiboShellState,
  goToSection: (section: QuiboSectionId) => void,
  settingsWindow: QuiboSettingsWindowState
): void {
  useQuiboTextFieldShortcuts()
  const t = useTranslate()
  const request =
    usePluginStatusBarOverrides()[QUIBO_FACTORY_PLUGIN_KEY]?.['shell-command']?.text ?? ''

  const switchOrganisation = (): void => {
    const { orgs, activeOrg, orgsError, orgsLoading, selectOrg } = state
    const index = orgs.findIndex((org) => org.name === activeOrg?.name)
    const next = orgs[(index + 1) % orgs.length]
    if (next && next.name !== activeOrg?.name) {
      selectOrg(next.name)
    } else if (orgsError) {
      toast.error(orgsError)
    } else if (orgsLoading) {
      toast.info(t('quibo.shell.commands.orgsLoading', 'Organisations are still loading.'))
    } else {
      toast.info(
        t('quibo.shell.commands.noOtherOrg', 'There is no other organisation to switch to.')
      )
    }
  }

  const run = useEffectEvent((commandId: string) => {
    const section = SECTION_COMMANDS[commandId]
    if (section) {
      const go = (): void => goToSection(section)
      if (settingsWindow.open) {
        settingsWindow.requestClose(go)
      } else {
        go()
      }
    } else if (commandId === 'open-settings') {
      settingsWindow.openSettings()
    } else if (commandId === 'switch-organisation') {
      switchOrganisation()
    }
  })

  useEffect(() => {
    const [commandId, sentAt] = request.split('@')
    // A reloaded window still reads the last command; other windows leave it to the main one.
    if (Number(sentAt) >= performance.timeOrigin && isMainWindow()) {
      run(commandId)
    }
  }, [request])
}
