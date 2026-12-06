import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import { getSettingsFocusedExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { taskSourceRuntimeTarget } from '../../../lib/work-items/task-source-runtime-target'
import { getLinearHostTarget, type LinearScopeSource } from '@/runtime/linear/linear-host-scope'

type DefaultHostSettings = Pick<GlobalSettings, 'activeRuntimeEnvironmentId'> | null | undefined

function readDefaultHost(settings: DefaultHostSettings): RuntimeClientTarget {
  return (
    ipcOrRuntimeTargetForHostId(getSettingsFocusedExecutionHostId(settings)) ?? { kind: 'local' }
  )
}

/**
 * The "Default host for new projects" setting. Only a creation flow with no source row reads it;
 * everything else routes by the resource's owner.
 */
export function defaultCreationHost(settings: DefaultHostSettings): RuntimeClientTarget {
  return readDefaultHost(settings)
}

/**
 * Initial host of a row-less source (Linear, Jira) or a settings scope, until the page's own host
 * picker overrides it.
 */
export function defaultScopeHost(settings: DefaultHostSettings): RuntimeClientTarget {
  return readDefaultHost(settings)
}

/** "No source chosen yet": a row-less source that runs on the default scope host. */
export type DefaultScopeSource = { kind: 'default-scope'; settings: DefaultHostSettings }

export function defaultScopeSource(settings: DefaultHostSettings): DefaultScopeSource {
  return { kind: 'default-scope', settings }
}

/** A row-less source: its task-source context, an explicit host, Linear's chosen host, or the default scope host. */
export type RowLessSource =
  | TaskSourceContext
  | RuntimeClientTarget
  | DefaultScopeSource
  | LinearScopeSource

export function rowLessSourceTarget(source: RowLessSource): RuntimeClientTarget {
  if (source.kind === 'task-source') {
    return taskSourceRuntimeTarget(source)
  }
  if (source.kind === 'linear-scope') {
    return getLinearHostTarget(source.settings)
  }
  return source.kind === 'default-scope' ? readDefaultHost(source.settings) : source
}
