import React, { useEffect, useMemo, useRef } from 'react'
import { PLUGIN_PANEL_FRAME_NAME_PREFIX } from '../../../../../shared/plugins/frames/plugin-frame-bridge'
import { pluginEvent } from '../../../../../shared/plugins/frames/plugin-protocol'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { extractTaskSourceRemoteInfo } from '../../../../../shared/work-items/task-source-handlers'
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
import type { TaskPageComposerActionsModel } from '../use-task-page-composer-actions'

const TASK_SOURCE_CONTEXT_EVENT = 'orca.taskSource.context'

function PluginTaskSourceMessage({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-center text-sm text-muted-foreground">
      {children}
    </div>
  )
}

export function PluginTaskSourceView({
  model
}: {
  model: TaskPageComposerActionsModel
}): React.JSX.Element {
  const t = useTranslate()
  const { taskSource, pluginTaskSources, selectedRepos, sourceRepoSelection } = model
  const source = useMemo(
    () => pluginTaskSources.find((entry) => entry.sourceKey === taskSource) ?? null,
    [pluginTaskSources, taskSource]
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
  const frameKey = entry.status === 'ready' ? `${taskSource}:${entry.revision}` : null
  const { onFrameLoad } = usePluginFrameHost({
    surface: 'panel',
    frameRef,
    frameKey: declarative ? null : frameKey,
    sessionToken: entry.status === 'ready' ? entry.sessionToken : null,
    onUnresponsive: markUnresponsive,
    onGuestGone: remountGone,
    visible: true
  })

  const taskContextPayload = useMemo(() => {
    const consumedIds = new Set(sourceRepoSelection.consumedRepos.map((repo) => repo.id))
    const projectEntry = (repo: (typeof selectedRepos)[number]) => {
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
        consumed: consumedIds.has(repo.id)
      }
    }
    const selectedProjects = selectedRepos.map(projectEntry)
    return {
      sourceKey: taskSource,
      sourceId: source?.id ?? null,
      pluginKey: source?.pluginKey ?? null,
      selectedProjects,
      consumedProjects: selectedProjects.filter((project) => project.consumed)
    }
  }, [selectedRepos, source?.id, source?.pluginKey, sourceRepoSelection.consumedRepos, taskSource])

  const declarativeHostEvent = useMemo(
    () => ({ event: TASK_SOURCE_CONTEXT_EVENT, payload: taskContextPayload }),
    [taskContextPayload]
  )

  // Push current repo selection into HTML task-source frames only when the loaded entry matches the active source.
  const entryMatchesSource =
    entry.status === 'ready' &&
    source !== null &&
    entry.pluginKey === source.pluginKey &&
    entry.contributionId === source.id
  useEffect(() => {
    if (!frameKey || declarative || !entryMatchesSource) {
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
  }, [declarative, entryMatchesSource, frameKey, taskContextPayload])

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
          key={guest.dev ? `${taskSource}:dev` : frameKey}
          tabKey={taskSource}
          hotReload={guest.dev === true}
          panelId={source.id}
          title={source.title}
          guest={guest}
          frameKey={frameKey}
          sessionToken={entry.sessionToken}
          visible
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
        name={`${PLUGIN_PANEL_FRAME_NAME_PREFIX}${taskSource}`}
        srcDoc={frameDocument ?? ''}
        onLoad={onFrameLoad}
        title={source.title}
      />
    </div>
  )
}
