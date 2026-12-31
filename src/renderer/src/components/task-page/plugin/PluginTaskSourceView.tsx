import React, { useEffect, useMemo, useRef, useState } from 'react'
import { PLUGIN_PANEL_FRAME_NAME_PREFIX } from '#shared/plugins/frames/plugin-frame-bridge'
import { pluginEvent } from '#shared/plugins/frames/plugin-protocol'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { PluginTaskSourceId } from '#shared/work-items/task-providers'
import { extractTaskSourceRemoteInfo } from '#shared/work-items/task-source-handlers'
import { fillPluginPanelShell } from '../../plugins/frames/plugin-panel-design-token-css'
import {
  PluginFrameView,
  pluginFrameWindowOf,
  usablePluginFrameGuest,
  type PluginFrameElement
} from '../../plugins/frames/plugin-frame-element'
import { usePluginFrameEntry } from '../../plugins/frames/use-plugin-frame-entry'
import { usePluginFrameHost } from '../../plugins/frames/use-plugin-frame-host'
import { PluginDeclarativePanel } from '../../right-sidebar/plugin-panels/declarative/PluginDeclarativePanel'
import { useTranslate } from '@/i18n/use-translate'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { TaskPageGroups } from '../task-page-groups'

import type { Repo } from '#shared/repository/repo-types'

const TASK_SOURCE_CONTEXT_EVENT = 'orca.taskSource.context'

function buildTaskSourceContextPayload(
  sourceKey: PluginTaskSourceId,
  source: { id: string; pluginKey: string; hasWorkspaceRead?: boolean } | null,
  consumedRepos: readonly Repo[]
) {
  const visibleProjects =
    source?.hasWorkspaceRead === true
      ? consumedRepos.map((repo) => {
          const remote = extractTaskSourceRemoteInfo(repo)
          return {
            id: repo.id,
            name: repo.displayName,
            path: repo.path,
            hostId: getRepoExecutionHostId(repo),
            remoteUrl: remote.remoteUrl,
            remoteCanonicalKey: remote.canonicalKey,
            remoteHost: remote.rawBareHost ?? remote.bareHost,
            repoPath: remote.repoPath,
            consumed: true
          }
        })
      : []
  return {
    sourceKey,
    sourceId: source?.id ?? null,
    pluginKey: source?.pluginKey ?? null,
    selectedProjects: visibleProjects,
    consumedProjects: visibleProjects
  }
}

function PluginTaskSourceMessage({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-center text-sm text-muted-foreground">
      {children}
    </div>
  )
}

export function PluginTaskSourceView({
  sourceKey,
  visible = true,
  groups,
  onEvict
}: {
  sourceKey: PluginTaskSourceId
  visible?: boolean
  groups: Pick<TaskPageGroups, 'listOptions' | 'repoScope' | 'sourceState'>
  onEvict?: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const { pluginTaskSources, taskSourceHandlerRegistry } = groups.listOptions
  const { selectedRepos } = groups.repoScope
  const { taskSource, sourceRepoSelection } = groups.sourceState
  const source = useMemo(
    () => pluginTaskSources.find((entry) => entry.sourceKey === sourceKey) ?? null,
    [pluginTaskSources, sourceKey]
  )
  const frameRef = useRef<PluginFrameElement | null>(null)
  const { entry, markUnresponsive, remountGone } = usePluginFrameEntry(
    'task-source',
    source?.pluginKey ?? null,
    source?.id ?? null
  )
  const guest = usablePluginFrameGuest(entry.status === 'ready' ? entry.guest : undefined)
  const declarative = entry.status === 'ready' && entry.ui === 'components'
  const shellHtml = entry.status === 'ready' && !guest && !declarative ? entry.html : null
  const frameDocument = useMemo(
    () => (shellHtml ? fillPluginPanelShell(shellHtml) : null),
    [shellHtml]
  )
  const frameKey = entry.status === 'ready' ? `${sourceKey}:${entry.revision}` : null
  // Keep a hidden task source only while it stays ready on the document last shown.
  const [shownFrameKey, setShownFrameKey] = useState(frameKey)
  if (visible && shownFrameKey !== frameKey) {
    setShownFrameKey(frameKey)
  }
  const staleWhileHidden =
    !visible && (declarative || frameKey === null || frameKey !== shownFrameKey)
  const onGuestGone = visible ? remountGone : onEvict
  const { onFrameLoad } = usePluginFrameHost({
    surface: 'panel',
    frameRef,
    frameKey: declarative || staleWhileHidden ? null : frameKey,
    sessionToken: entry.status === 'ready' ? entry.sessionToken : null,
    onUnresponsive: markUnresponsive,
    onGuestGone,
    visible
  })

  useEffect(() => {
    if (staleWhileHidden) {
      onEvict?.()
    }
  }, [onEvict, staleWhileHidden])

  const consumedRepos = useMemo(
    () =>
      sourceKey === taskSource
        ? sourceRepoSelection.consumedRepos
        : taskSourceHandlerRegistry.selectReposForSource(sourceKey, selectedRepos).consumedRepos,
    [
      selectedRepos,
      sourceKey,
      sourceRepoSelection.consumedRepos,
      taskSource,
      taskSourceHandlerRegistry
    ]
  )

  const taskContextPayload = useMemo(
    () => buildTaskSourceContextPayload(sourceKey, source, consumedRepos),
    [consumedRepos, source, sourceKey]
  )

  const declarativeHostEvent = useMemo(
    () => ({ event: TASK_SOURCE_CONTEXT_EVENT, payload: taskContextPayload }),
    [taskContextPayload]
  )

  // Push current repo selection into HTML task-source frames only when visible and the entry matches.
  const entryMatchesSource =
    entry.status === 'ready' &&
    source !== null &&
    entry.pluginKey === source.pluginKey &&
    entry.contributionId === source.id
  useEffect(() => {
    if (!visible || !frameKey || declarative || !entryMatchesSource) {
      return
    }
    const postContext = (): void => {
      pluginFrameWindowOf(frameRef.current)?.postMessage(
        pluginEvent(TASK_SOURCE_CONTEXT_EVENT, taskContextPayload),
        '*'
      )
    }
    postContext()
    const element = frameRef.current
    if (!element) {
      return
    }
    const readyEvent = element instanceof HTMLIFrameElement ? 'load' : 'dom-ready'
    element.addEventListener(readyEvent, postContext)
    return () => {
      element.removeEventListener(readyEvent, postContext)
    }
  }, [declarative, entryMatchesSource, frameKey, taskContextPayload, visible])

  if (staleWhileHidden) {
    return null
  }

  if (!source) {
    return (
      <PluginTaskSourceMessage>
        {t(
          'auto.components.TaskPage.pluginSourceUnavailable',
          'This plugin task source is no longer available.'
        )}
      </PluginTaskSourceMessage>
    )
  }

  if (entry.status === 'loading') {
    return (
      <PluginTaskSourceMessage>
        {t('auto.components.TaskPage.pluginSourceLoading', 'Loading task source...')}
      </PluginTaskSourceMessage>
    )
  }

  if (entry.status === 'unresponsive') {
    return (
      <PluginTaskSourceMessage>
        {t(
          'auto.components.TaskPage.pluginSourceUnresponsive',
          'This plugin task source stopped responding and was suspended.'
        )}
      </PluginTaskSourceMessage>
    )
  }

  if (entry.status === 'error') {
    return (
      <PluginTaskSourceMessage>
        {t(
          'auto.components.TaskPage.pluginSourceLoadFailed',
          'The plugin task source could not be loaded.'
        )}
      </PluginTaskSourceMessage>
    )
  }

  if (declarative) {
    return guest && frameKey ? (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
        <PluginDeclarativePanel
          key={guest.dev ? `${sourceKey}:dev` : frameKey}
          tabKey={sourceKey}
          hotReload={guest.dev === true}
          panelId={source.id}
          title={source.title}
          guest={guest}
          frameKey={frameKey}
          sessionToken={entry.sessionToken}
          visible={visible}
          hostEvent={declarativeHostEvent}
          onUnresponsive={markUnresponsive}
          onGuestGone={remountGone}
        />
      </div>
    ) : (
      <PluginTaskSourceMessage>
        {isWebClientLocation()
          ? t(
              'auto.components.right.sidebar.PluginPanel.needsDesktop',
              'This panel runs only in the Orca desktop app.'
            )
          : t(
              'auto.components.right.sidebar.PluginPanel.needsIsolatedFrames',
              'This panel is not available: it needs isolated plugin frames, which are turned off.'
            )}
      </PluginTaskSourceMessage>
    )
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
      <PluginFrameView
        key={frameKey}
        frameRef={frameRef}
        guest={guest}
        name={`${PLUGIN_PANEL_FRAME_NAME_PREFIX}${sourceKey}`}
        srcDoc={frameDocument ?? ''}
        onLoad={onFrameLoad}
        title={source.title}
      />
    </div>
  )
}
