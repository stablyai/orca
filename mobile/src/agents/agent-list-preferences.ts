import AsyncStorage from '@react-native-async-storage/async-storage'
import { useEffect, useState } from 'react'
import { Alert } from 'react-native'
import * as z from 'zod'
import { normalizedExecutionHostIdSchema } from '../../../src/shared/execution-host/execution-host-id-schema'
import { translate } from '../i18n/mobile-i18n'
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

export function useAgentListView() {
  const [temporary, setTemporary] = useState<AgentListView | null>(null)
  const [failedWrite, setFailedWrite] = useState<AgentListView | null>(null)
  async function saveView(view: StoredView) {
    if (view && view !== 'error') {
      try {
        await AsyncStorage.setItem(AGENT_LIST_VIEW_KEY, JSON.stringify(view))
      } catch {
        // Rolling back to a stored All hosts view would silently widen bulk actions.
        setFailedWrite(view)
      }
    }
  }
  const { value, setValue, persist, refresh } = useSerializedStoredState(null, loadView, saveView)
  useEffect(() => {
    if (value === null) {
      refresh()
    } else if (value === failedWrite) {
      Alert.alert(
        translate(
          'agents.list.saveFailed',
          'Couldn’t save session filters. Your changes are still active in this view.'
        )
      )
    }
  }, [value, refresh, failedWrite])
  const setView = (change: AgentListView | 'reset') => {
    if (value === 'error' && change !== 'reset') {
      setTemporary(change)
      return
    }
    // Each write needs a distinct identity, even consecutive resets.
    const next = { ...(change === 'reset' ? DEFAULT_AGENT_LIST_VIEW : change) }
    setValue(next)
    persist(next)
  }
  return {
    view: value === 'error' ? temporary : value,
    failed: value === 'error' && !temporary,
    isTemporary: value === 'error' && temporary !== null,
    setView,
    retry: () => setValue(null),
    showAll: () => setTemporary(DEFAULT_AGENT_LIST_VIEW)
  }
}
