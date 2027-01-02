import { z } from 'zod'
import { rendererKeybindings } from '../../../window/renderer-focus-mirror'
import { KEYBINDING_DEFINITIONS } from '#shared/keybindings/definitions'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
import { isFloatingWorkspaceKeybindingActionId } from '#shared/settings/floating-workspace-cohort'
import { isAgentInjectingInput } from '../../cdp/input/agent-input-injection'
import { browserManager } from '../../guest-lifecycle/manager/browser-manager'
import {
  emitBrowserExtensionEvent,
  getBrowserExtensionProfileIdForSession
} from '../api-runtime/browser-extension-api-host'
import {
  EXECUTE_ACTION_COMMANDS,
  readBrowserExtensionCommands,
  shortcutMatchesInput
} from '../actions/browser-extension-commands'
import {
  MAX_LOCALIZED_BATCH_CHARS,
  MAX_LOCALIZED_CHARS
} from '../installation/browser-extension-manifest'
import { localizeCommandDescriptions } from '../installation/browser-extension-manifest-client'
import { grantBrowserExtensionActiveTab } from '../permissions/browser-extension-active-tab'
import {
  defineBrowserExtensionMethod,
  registerBrowserExtensionNamespace
} from '../api-runtime/browser-extension-namespace-registry'
import {
  describeBrowserExtensionTab,
  resolveBrowserExtensionTab
} from '../tabs-and-windows/browser-extension-tab-model'
import { runBrowserExtensionToolbarAction } from '../actions/browser-extension-toolbar'
import { noteBrowserExtensionUserGesture } from '../permissions/browser-extension-user-gesture'

function isOrcaShortcut(contents: Electron.WebContents, input: Electron.Input): boolean {
  const page = browserManager.getRendererContextForGuest(contents.id)
  const overrides = rendererKeybindings(
    page?.renderer,
    browserManager.getKeybindingOverrides(),
    page && browserManager.getWorktreeIdForTab(page.browserPageId)
  )
  const floatingActive = browserManager.getFloatingWorkspaceShortcutsActive()
  return KEYBINDING_DEFINITIONS.some(
    (definition) =>
      (floatingActive || !isFloatingWorkspaceKeybindingActionId(definition.id)) &&
      keybindingMatchesAction(definition.id, input, process.platform, overrides)
  )
}

function findCommand(
  session: Electron.Session,
  input: Electron.Input
): { extension: Electron.Extension; name: string } | null {
  for (const extension of session.extensions.getAllExtensions()) {
    for (const command of readBrowserExtensionCommands(extension.manifest, process.platform)) {
      if (command.binding && shortcutMatchesInput(command.binding, input, process.platform)) {
        return { extension, name: command.name }
      }
    }
  }
  return null
}

/** Shortcut keys typed into a tab or popout in an extension session; Orca's shortcuts win. */
export function observeBrowserExtensionCommands(contents: Electron.WebContents): void {
  contents.on('before-input-event', (event, input) => {
    if (
      event.defaultPrevented ||
      input.type !== 'keyDown' ||
      input.isAutoRepeat ||
      !(input.control || input.meta || input.alt) ||
      isAgentInjectingInput(contents)
    ) {
      return
    }
    const session = contents.session
    const browserProfileId = getBrowserExtensionProfileIdForSession(session)
    const match = browserProfileId ? findCommand(session, input) : null
    if (!browserProfileId || !match || isOrcaShortcut(contents, input)) {
      return
    }
    event.preventDefault()
    const { extension, name } = match
    noteBrowserExtensionUserGesture(session, extension.id)
    if (EXECUTE_ACTION_COMMANDS.has(name)) {
      runBrowserExtensionToolbarAction(contents, extension).catch((error: unknown) => {
        console.warn('[browser-extensions] Could not run the extension action:', error)
      })
      return
    }
    const entry = resolveBrowserExtensionTab(contents.id)
    if (entry) {
      grantBrowserExtensionActiveTab(extension, entry.contents.id)
    }
    const tab = entry ? describeBrowserExtensionTab(extension, entry) : undefined
    emitBrowserExtensionEvent(
      { session, extensionId: extension.id },
      'commands',
      'onCommand',
      tab ? [name, tab] : [name]
    )
  })
}

export function registerCommandsNamespace(): void {
  registerBrowserExtensionNamespace('commands', {
    methods: {
      getAll: defineBrowserExtensionMethod(z.tuple([]), async ({ extension }) => {
        const commands = readBrowserExtensionCommands(extension.manifest, process.platform).map(
          ({ name, description, shortcut }) => ({ name, description, shortcut })
        )
        // Chromium skips dotted command names. Expanding other descriptions twice corrupts literal tokens.
        const locale = extension.manifest?.default_locale
        if (typeof locale === 'string') {
          let remaining = MAX_LOCALIZED_BATCH_CHARS
          const raw = commands.filter(({ name, description }) => {
            if (
              description.length > Math.min(remaining, MAX_LOCALIZED_CHARS) ||
              !name.includes('.') ||
              !description.includes('__MSG_')
            ) {
              return false
            }
            remaining -= description.length
            return true
          })
          if (raw.length) {
            const labels = await localizeCommandDescriptions(
              extension.path,
              locale,
              raw.map((command) => command.description)
            )
            raw.forEach((command, index) => {
              command.description = labels[index]
            })
          }
        }
        return commands
      })
    },
    events: ['onCommand']
  })
}
