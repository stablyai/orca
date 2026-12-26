import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject
} from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useTranslate } from '@/i18n/use-translate'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  isCurrentModelFolded,
  type modelPickerSections
} from '#shared/agent-session/options/model-catalog/legacy-agent-models'
import { optionCatalogAgent } from '#shared/agent-session/options/option-catalog-agent'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  MAX_PINNED_MODELS,
  stepPinnedModel,
  type AgentPinnedModels
} from '#shared/settings/agent-pinned-models'
import {
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../settings/host-scope/use-host-setting'
import type { AgentPickerModelPinMenuProps } from './AgentPickerModelPinMenu'
import { useLegacyModelsExpanded } from './use-legacy-models-expanded'

const NO_PINS: readonly string[] = []
/** Each server's last read pins, so a reopened list does not reorder when its settings arrive. */
const lastServerPins = new Map<string, AgentPinnedModels>()

/** One agent's pins on `target`. `save` is absent where that host cannot store them. */
function useAgentPins(
  agent: string | undefined,
  target: RuntimeClientTarget | null
): {
  pinned: readonly string[]
  pending?: boolean
  save?: (pins: readonly string[]) => Promise<void>
} {
  const t = useTranslate()
  const localPins = useAppStoreKey('settings', (settings) => settings?.agentPinnedModels)
  const owner: RuntimeClientTarget = target ?? { kind: 'local' }
  // A browser's own settings are not those of a host that runs agents.
  const available = target !== null && (target.kind !== 'local' || !isWebClientLocation())
  const { setting, readOnly, pending, update } = useHostSetting({
    owner,
    available,
    settingKey: 'agentPinnedModels',
    localSettings: { agentPinnedModels: localPins },
    updateLocalSettings: appStoreActions.updateSettingsOrThrow,
    updateFailedMessage: getHostSettingUpdateFailedMessage(useSettingsHostLabel(owner), t)
  })
  const environmentId = owner.kind === 'environment' ? owner.environmentId : null
  const read = setting.state === 'ready' ? setting.value : undefined
  useEffect(() => {
    if (environmentId && read) {
      lastServerPins.set(environmentId, read)
    }
  }, [environmentId, read])
  if (!agent || !available) {
    return { pinned: NO_PINS }
  }
  const key = optionCatalogAgent(agent)
  const last =
    environmentId && setting.state !== 'unsupported' ? lastServerPins.get(environmentId) : undefined
  return {
    pinned: (read ?? last)?.[key] ?? NO_PINS,
    pending,
    save:
      read && !readOnly
        ? (pins) => update({ [key]: [...pins] }, { ...read, [key]: [...pins] })
        : undefined
  }
}

/** A model list's pins, its More models fold, and the menu and keys that edit the pins. */
export function usePinnedModels({
  agent,
  target,
  models,
  current,
  searching,
  list
}: {
  agent: string | undefined
  /** The host whose pins apply; null keeps pins off. */
  target: RuntimeClientTarget | null
  models: Parameters<typeof modelPickerSections>[0]['models']
  current: string | undefined
  searching: boolean
  list: RefObject<HTMLElement | null>
}) {
  const { pinned, pending, save } = useAgentPins(agent, target)
  const [sending, setSending] = useState(false)
  // A refused pin stays listed until the server is read again; the next edit must not save it.
  const saving = sending || pending
  const writable = save && !saving
  const [legacyExpanded, toggleLegacy, , expandLegacy] = useLegacyModelsExpanded(
    isCurrentModelFolded(models, current, pinned)
  )
  const listed = new Set(
    models.flatMap((model) => {
      const id = model.id ?? model.value
      return model.hidden && id !== current && !pinned.includes(id) ? [] : [id]
    })
  )
  const [menuOpen, setMenuOpen] = useState(false)
  const [opened, setOpened] = useState({ id: '', pins: NO_PINS, x: 0, y: 0 })

  // Rows move once the pins change, before a server answers the write and after a local one.
  const stepped = useRef<Element | null>(null)
  useLayoutEffect(() => {
    stepped.current?.scrollIntoView({ block: 'nearest' })
    stepped.current = null
  }, [pinned])

  const pinnableId = (row: Element | null | undefined): string | null => {
    const id = row?.getAttribute('data-value')
    return save && id && listed.has(id) ? id : null
  }
  const openMenu = (id: string, x: number, y: number): void => {
    // Ignored while saving, but the row still takes the event: a chat would open its own menu.
    if (!saving) {
      setOpened({ id, pins: pinned, x, y })
      setMenuOpen(true)
    }
  }
  const arrange = (id: string, next: readonly string[]): void => {
    if (!save || saving) {
      return
    }
    // The rest folds on the first pin and an unpinned model joins it; neither may leave the list.
    if (next.includes(id) !== pinned.includes(id)) {
      expandLegacy()
    }
    setSending(true)
    void save(next).finally(() => setSending(false))
  }
  const toggleFor = (id: string) => {
    const active = pinned.includes(id)
    // Stays while saving: without the button, a second click would pick the model.
    if (!save || !listed.has(id) || (!active && pinned.length >= MAX_PINNED_MODELS)) {
      return undefined
    }
    return () => arrange(id, active ? pinned.filter((pin) => pin !== id) : [...pinned, id])
  }

  const onContextMenu = useEffectEvent((event: MouseEvent) => {
    if (!(event.target instanceof Element)) {
      return
    }
    const id = list.current?.contains(event.target)
      ? pinnableId(event.target.closest('[cmdk-item]'))
      : null
    // Windows sends this on the menu key's release, when the open menu already has the focus.
    if (id || event.target.closest('[data-model-pin-menu]')) {
      event.preventDefault()
      event.stopPropagation()
    }
    if (id) {
      openMenu(id, event.clientX, event.clientY)
    }
  })
  // Why on the window: a chat captures right-clicks inside its popovers for its own menu.
  useEffect(() => {
    window.addEventListener('contextmenu', onContextMenu, true)
    return () => window.removeEventListener('contextmenu', onContextMenu, true)
  }, [])

  /** Takes a pin key on the highlighted row before the list does; false otherwise. */
  const onKeyDown = (event: KeyboardEvent): boolean => {
    const row = list.current?.querySelector(
      '[cmdk-item][data-selected="true"]:not([data-disabled="true"])'
    )
    const id = pinnableId(row)
    if (!row || !id || isImeOwnedKeyboardEvent(event)) {
      return false
    }
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault()
      const { left, bottom } = row.getBoundingClientRect()
      openMenu(id, left, bottom)
      return true
    }
    const arrow = event.key === 'ArrowUp' || event.key === 'ArrowDown'
    if (!arrow || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || searching) {
      return false
    }
    const next = stepPinnedModel(pinned, listed, id, event.key === 'ArrowUp' ? -1 : 1)
    event.preventDefault()
    if (next !== pinned) {
      stepped.current = row
      arrange(id, next)
    }
    return true
  }

  const menu: AgentPickerModelPinMenuProps | null = writable
    ? { ...opened, open: menuOpen, onOpenChange: setMenuOpen, listed, searching, list, arrange }
    : null
  return { pinned, toggleFor, legacyExpanded, toggleLegacy, menu, onKeyDown }
}
