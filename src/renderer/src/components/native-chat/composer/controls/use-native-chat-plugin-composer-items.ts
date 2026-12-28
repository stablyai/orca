import { createContext, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PluginHostListEntry } from '#shared/plugins/plugin-list-entry'
import type { SessionOptionDescriptor } from '#shared/native-chat/input/native-chat-session-options'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { shallow } from '@/store/shallow'
import {
  ensurePluginPanelsLoaded,
  fromPlugin,
  installedPluginDisplayNames,
  isLivePlugin,
  usePluginPanelsStore
} from '@/store/plugins/catalog/plugin-contribution-catalog'
import {
  pluginComposerItemResultSchema,
  type PluginComposerItemContribution,
  type PluginComposerItemPopover
} from '#shared/plugins/contributions/plugin-composer-item-contribution'

type ChatContext = {
  sessionId: string
  agent: string
  runtime: 'local' | 'remote'
  model: string | null
}
type Item = PluginComposerItemContribution & {
  key: string
  pluginKey: string
  pluginName: string
  revision: string | null
  devChangeCount: number | undefined
}
type Display = NonNullable<ReturnType<typeof pluginComposerItemResultSchema.parse>>
export type NativeChatPluginComposerItem = Omit<Item & Display, 'popover'> & {
  popover?: PluginComposerItemPopover
  running: boolean
  runCommand: (commandId: string) => Promise<void>
}

/** The model the chat's model pill shows: a provider fallback when one runs, else the selection. */
export function nativeChatSessionModel(
  snapshot: readonly SessionOptionDescriptor[] | undefined
): string | undefined {
  const model = snapshot?.find((descriptor) => descriptor.category === 'model')
  return (
    model?.fallbackModel ?? (model?.kind.type === 'select' ? model.kind.currentValue : undefined)
  )
}

async function invokeComposerItemCommand(
  item: Item,
  commandId: string,
  chat: ChatContext
): Promise<unknown> {
  return window.api.plugins.invokeCommand({
    pluginKey: item.pluginKey,
    commandId,
    args: { ...chat, itemId: item.id }
  })
}

const EMPTY_ITEMS: NativeChatPluginComposerItem[] = []
export const NativeChatPluginComposerItems = createContext(EMPTY_ITEMS)
let previousPlugins: readonly PluginHostListEntry[] | undefined
let previousItems: Item[] = []

function sameItem(left: Item, right: Item): boolean {
  const { popover: leftPopover, ...leftFields } = left
  const { popover: rightPopover, ...rightFields } = right
  return (
    shallow(leftFields, rightFields) && JSON.stringify(leftPopover) === JSON.stringify(rightPopover)
  )
}

function selectComposerItems({ plugins }: { plugins: readonly PluginHostListEntry[] }): Item[] {
  if (previousPlugins === plugins) {
    return previousItems
  }
  const names = installedPluginDisplayNames(plugins)
  // Resolved displays follow unchanged items across plugin list updates, including reorders.
  const previousByKey = new Map(previousItems.map((item) => [item.key, item]))
  const items = plugins.filter(isLivePlugin).flatMap((plugin) =>
    (plugin.composerItems ?? []).map((contribution) => {
      const item = {
        ...fromPlugin(plugin, contribution, names),
        key: `${plugin.pluginKey}/${contribution.id}`,
        revision: plugin.source?.contentHash ?? plugin.consentFingerprint,
        devChangeCount: plugin.devChangeCount
      }
      const previous = previousByKey.get(item.key)
      return previous && sameItem(previous, item) ? previous : item
    })
  )
  previousPlugins = plugins
  // Starting or reaping a worker changes the list but must not trigger another resolution.
  if (!shallow(items, previousItems)) {
    previousItems = items
  }
  return previousItems
}

export function useNativeChatPluginComposerItems(
  { sessionId, agent, runtime, model }: Partial<ChatContext>,
  isWorking: boolean
): NativeChatPluginComposerItem[] {
  const items = usePluginPanelsStore(selectComposerItems)
  const chat = useMemo(
    () =>
      sessionId && agent && runtime && !isWebClientLocation()
        ? { sessionId, agent, runtime, model: model ?? null }
        : null,
    [sessionId, agent, runtime, model]
  )
  useEffect(() => {
    if (chat) {
      ensurePluginPanelsLoaded()
    }
  }, [chat])
  const [resolved, setResolved] = useState<{
    chat: ChatContext
    values: Map<Item, Display | null>
  }>()
  const resolver = useRef<{
    chat: ChatContext
    items: Item[]
    resolve: (item: Item) => Promise<void>
  }>(null)
  const openedSession = useRef<string | null>(null)
  const pendingCommands = useRef(new Set<string>())
  const [running, setRunning] = useState<ReadonlySet<string>>(() => new Set())

  useEffect(() => {
    if (openedSession.current !== chat?.sessionId) {
      openedSession.current = null
    }
    if (!chat) {
      return
    }
    const context = chat
    let active = true
    const latest = new Map<string, symbol>()
    async function resolve(item: Item): Promise<void> {
      if (!item.resolve) {
        return
      }
      const request = Symbol()
      latest.set(item.key, request)
      try {
        const raw = await invokeComposerItemCommand(item, item.resolve, context)
        if (!active || latest.get(item.key) !== request) {
          return
        }
        const result = pluginComposerItemResultSchema.safeParse(raw)
        if (result.success) {
          setResolved((previous) => {
            const prior = previous?.chat === context ? previous.values : undefined
            const values = new Map<Item, Display | null>()
            for (const current of items) {
              const value = prior?.get(current)
              if (value !== undefined) {
                values.set(current, value)
              }
            }
            values.set(item, result.data)
            return { chat: context, values }
          })
        }
      } catch {
        // A refresh failure keeps the last successful display for this chat.
      }
    }
    resolver.current = { chat, items, resolve }
    // Defer the initial call so effect replay cannot consume the chat's first resolution.
    queueMicrotask(() => {
      if (!active || (isWorking && openedSession.current === chat.sessionId)) {
        return
      }
      if (items.some((item) => item.resolve)) {
        openedSession.current = chat.sessionId
        for (const item of items) {
          void resolve(item)
        }
      }
    })
    return () => {
      active = false
      resolver.current = null
    }
  }, [chat, isWorking, items])

  const runItemCommand = useCallback(
    async (item: Item, commandId: string, commandKey: string) => {
      if (!chat || pendingCommands.current.has(commandKey)) {
        return
      }
      pendingCommands.current.add(commandKey)
      setRunning(new Set(pendingCommands.current))
      return invokeComposerItemCommand(item, commandId, chat)
        .then(async () => {
          const current = resolver.current
          if (!current || !shallow(current.chat, chat)) {
            return
          }
          const currentItem = current.items.find((candidate) => candidate.key === item.key)
          if (currentItem && sameItem(currentItem, item)) {
            await current.resolve(currentItem)
          }
        })
        .finally(() => {
          pendingCommands.current.delete(commandKey)
          setRunning(new Set(pendingCommands.current))
        })
    },
    [chat]
  )

  return useMemo(() => {
    if (!chat || items.length === 0) {
      return EMPTY_ITEMS
    }
    // Why per context: another model's display would misstate what a click sends.
    const values = resolved?.chat === chat ? resolved.values : undefined
    return items.flatMap((item) => {
      const value = values?.get(item)
      const { popover: configuredPopover, ...defaults } = item
      const { popover: details, ...updates } = value ?? {}
      const display = { ...defaults, ...updates }
      if (value === null || display.visible === false || (!display.text && !display.icon)) {
        return []
      }
      const popover =
        configuredPopover && details !== null ? { ...configuredPopover, ...details } : undefined
      const commandKey = JSON.stringify([chat.sessionId, chat.agent, chat.runtime, item.key])
      return [
        {
          ...display,
          popover,
          running: running.has(commandKey),
          runCommand: (commandId: string) => runItemCommand(item, commandId, commandKey)
        }
      ]
    })
  }, [chat, items, resolved, running, runItemCommand])
}
