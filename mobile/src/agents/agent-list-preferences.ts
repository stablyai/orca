import AsyncStorage from '@react-native-async-storage/async-storage'
import { useEffect } from 'react'
import * as z from 'zod'
import { normalizedExecutionHostIdSchema } from '../../../src/shared/execution-host/execution-host-id-schema'
import { useSerializedStoredState } from '../storage/use-serialized-stored-state'
import {
  AGENT_LIST_GROUP_BY_CHOICES,
  DEFAULT_AGENT_LIST_VIEW,
  type AgentListView
} from './agent-list-model'

const AGENT_LIST_VIEW_KEY = 'orca:agentListView'

const storedView = z.object({
  executionHost: z
    .object({
      computerId: z.string().regex(/\S/),
      id: normalizedExecutionHostIdSchema,
      via: normalizedExecutionHostIdSchema.optional(),
      label: z.string().regex(/\S/),
      installationId: z.string().min(1).optional().catch(undefined),
      runtimeId: z.string().min(1).optional().catch(undefined)
    })
    .nullable()
    .default(null),
  groupBy: z.enum(AGENT_LIST_GROUP_BY_CHOICES).catch(DEFAULT_AGENT_LIST_VIEW.groupBy),
  showWorkers: z.boolean().catch(DEFAULT_AGENT_LIST_VIEW.showWorkers),
  unreadOnly: z.boolean().catch(DEFAULT_AGENT_LIST_VIEW.unreadOnly)
})

type StoredView = AgentListView | 'error' | null

async function loadView(): Promise<StoredView> {
  try {
    const raw = await AsyncStorage.getItem(AGENT_LIST_VIEW_KEY)
    return raw === null ? DEFAULT_AGENT_LIST_VIEW : storedView.parse(JSON.parse(raw))
  } catch {
    return 'error'
  }
}

async function saveView(view: StoredView): Promise<void> {
  if (view && view !== 'error') {
    await AsyncStorage.setItem(AGENT_LIST_VIEW_KEY, JSON.stringify(view))
  }
}

export function useAgentListView() {
  const { value, setValue, persist, refresh } = useSerializedStoredState(null, loadView, saveView)
  useEffect(() => {
    if (value === null) {
      refresh()
    }
  }, [value, refresh])
  const setView = (next: AgentListView) => {
    setValue(next)
    persist(next)
  }
  return { view: value, setView, retry: () => setValue(null) }
}
