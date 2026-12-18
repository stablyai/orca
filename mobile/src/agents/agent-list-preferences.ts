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
      label: z.string().regex(/\S/),
      installationId: z.string().min(1).optional().catch(undefined),
      runtimeId: z.string().min(1).optional().catch(undefined)
    })
    .nullable()
    .catch(null),
  groupBy: z.enum(AGENT_LIST_GROUP_BY_CHOICES).catch(DEFAULT_AGENT_LIST_VIEW.groupBy),
  showWorkers: z.boolean().catch(DEFAULT_AGENT_LIST_VIEW.showWorkers),
  unreadOnly: z.boolean().catch(DEFAULT_AGENT_LIST_VIEW.unreadOnly)
})

async function loadView(): Promise<AgentListView> {
  try {
    const raw = await AsyncStorage.getItem(AGENT_LIST_VIEW_KEY)
    return raw ? storedView.parse(JSON.parse(raw)) : DEFAULT_AGENT_LIST_VIEW
  } catch {
    return DEFAULT_AGENT_LIST_VIEW
  }
}

async function saveView(view: AgentListView | null): Promise<void> {
  if (view) {
    await AsyncStorage.setItem(AGENT_LIST_VIEW_KEY, JSON.stringify(view))
  }
}

export function useAgentListView() {
  const { value, setValue, persist, refresh } = useSerializedStoredState(null, loadView, saveView)
  useEffect(() => refresh(), [refresh])
  const setView = (next: AgentListView) => {
    setValue(next)
    persist(next)
  }
  return { view: value, setView }
}
