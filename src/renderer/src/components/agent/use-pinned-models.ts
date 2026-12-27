import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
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
import { focusSetupSearch, setupRowKey } from './agent-picker-search-rows'
import type { AgentPickerSetup } from '#shared/agent-launch/picker/agent-launch-picker-search'
import { useLegacyModelsExpanded } from './use-legacy-models-expanded'

const NO_PINS: readonly string[] = []
/** Each server's last read pins, so a reopened list does not reorder when its settings arrive. */
const lastServerPins = new Map<string, AgentPinnedModels>()

/** All agents' pins on `target`. `save` is absent where that host cannot store them. */
function useAgentPins(
  agent: string | undefined,
  target: RuntimeClientTarget | null
): {
  forAgent: (key: string) => readonly string[]
  pending?: boolean
  save?: (key: string, pins: readonly string[]) => Promise<void>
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
    return { forAgent: () => NO_PINS }
  }
  const last =
    environmentId && setting.state !== 'unsupported' ? lastServerPins.get(environmentId) : undefined
  return {
    forAgent: (key) => (read ?? last)?.[key] ?? NO_PINS,
    pending,
    save:
      read && !readOnly
        ? (key, pins) => update({ [key]: [...pins] }, { ...read, [key]: [...pins] })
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
  results,
  list
}: {
  agent: string | undefined
  /** The host whose pins apply; null keeps pins off. */
  target: RuntimeClientTarget | null
  models: Parameters<typeof modelPickerSections>[0]['models']
  current: string | undefined
  searching: boolean
  results?: readonly AgentPickerSetup[]
  list: RefObject<HTMLElement | null>
}) {
  const { forAgent, pending, save } = useAgentPins(agent, target)
  const key = optionCatalogAgent(agent ?? '')
  const pinned = forAgent(key)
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
  const [opened, setOpened] = useState({ id: '', key, pins: NO_PINS, x: 0, y: 0 })

  // Rows move once the pins change, before a server answers the write and after a local one.
  const stepped = useRef<Element | null>(null)
  useLayoutEffect(() => {
    stepped.current?.scrollIntoView({ block: 'nearest' })
    stepped.current = null
  }, [pinned])

  const pinTarget = (row: Element | null | undefined) => {
    const id = row?.getAttribute('data-value')
    if (!save || !id || row?.getAttribute('data-disabled') === 'true') {
      return null
    }
    const setup = results?.find((result) => setupRowKey(result) === id)
    if (setup) {
      return { id: setup.model.id, key: optionCatalogAgent(setup.entry.agent) }
    }
    return listed.has(id) ? { id, key } : null
  }
  const openMenu = (model: { id: string; key: string }, x: number, y: number): void => {
    // Ignored while saving, but the row still takes the event: a chat would open its own menu.
    if (!saving) {
      setOpened({ ...model, pins: forAgent(model.key), x, y })
      setMenuOpen(true)
    }
  }
  const arrange = (id: string, next: readonly string[], owner = key): void => {
    if (!save || saving) {
      return
    }
    if (owner === key && isCurrentModelFolded(models, id, next)) {
      expandLegacy()
    }
    setSending(true)
    void save(owner, next).finally(() => setSending(false))
  }
  const toggleFor = (id: string) => {
    const active = pinned.includes(id)
    // Stays while saving: without the button, a second click would pick the model.
    if (!save || !listed.has(id) || (!active && pinned.length >= MAX_PINNED_MODELS)) {
      return undefined
    }
    return () => arrange(id, active ? pinned.filter((pin) => pin !== id) : [...pinned, id])
  }

  const [dragging, setDragging] = useState<string | null>(null)
  const [destination, setDestination] = useState<string | null>(null)
  const canDrag = writable && !searching && pinned.filter((pin) => listed.has(pin)).length > 1
  const endDrag = () => {
    setDragging(null)
    setDestination(null)
    focusSetupSearch(list.current)
  }
  const dragFor = (id: string) => {
    if (!canDrag || !pinned.includes(id)) {
      return undefined
    }
    const from = dragging === null ? -1 : pinned.indexOf(dragging)
    const to = pinned.indexOf(id)
    return {
      draggable: true,
      'data-drop': destination === id && from !== to ? (from < to ? 'after' : 'before') : undefined,
      onDragStart(event: DragEvent) {
        event.stopPropagation()
        event.dataTransfer.effectAllowed = 'move'
        setDragging(id)
      },
      onDragOver(event: DragEvent) {
        if (from < 0) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = 'move'
        setDestination(id)
      },
      onDragLeave(event: DragEvent) {
        if (
          !(event.relatedTarget instanceof Node) ||
          !event.currentTarget.contains(event.relatedTarget)
        ) {
          setDestination(null)
        }
      },
      onDrop(event: DragEvent) {
        if (from < 0 || !dragging) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        endDrag()
        if (from === to) {
          return
        }
        const next = [...pinned]
        next.splice(from, 1)
        next.splice(to, 0, dragging)
        arrange(dragging, next)
      },
      onDragEnd: endDrag
    }
  }

  const onContextMenu = useEffectEvent((event: MouseEvent) => {
    if (!(event.target instanceof Element)) {
      return
    }
    const model = list.current?.contains(event.target)
      ? pinTarget(event.target.closest('[cmdk-item]'))
      : null
    // Windows sends this on the menu key's release, when the open menu already has the focus.
    if (model || event.target.closest('[data-model-pin-menu]')) {
      event.preventDefault()
      event.stopPropagation()
    }
    if (model) {
      openMenu(model, event.clientX, event.clientY)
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
    const model = pinTarget(row)
    if (!row || !model || isImeOwnedKeyboardEvent(event)) {
      return false
    }
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault()
      const { left, bottom } = row.getBoundingClientRect()
      openMenu(model, left, bottom)
      return true
    }
    const { id } = model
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
    ? {
        id: opened.id,
        pins: opened.pins,
        x: opened.x,
        y: opened.y,
        open: menuOpen,
        onOpenChange: setMenuOpen,
        listed,
        searching,
        list,
        arrange: (id, next) => arrange(id, next, opened.key)
      }
    : null
  return { pinned, dragFor, toggleFor, legacyExpanded, toggleLegacy, menu, onKeyDown }
}
