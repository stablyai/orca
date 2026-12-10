import { useMemo, type ReactNode } from 'react'
import { View } from 'react-native'
import { useBackClaim } from '../../navigation/use-back-claim'
import {
  BottomDrawer,
  OptionPager,
  useOptionPager,
  type OptionPagerControls
} from '../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import {
  getShownWorkspaceViewSections,
  type WorkspaceViewOptionKey,
  type WorkspaceViewSection
} from '../../../../src/shared/workspace-view/workspace-view-options'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import {
  getTranslatedHostContextLabel,
  resolveWorktreeHostId
} from '../../worktree/row-presentation/worktree-host-context-labels'
import { withServerHosts } from '../../worktree/execution-hosts/server-workspaces'
import { hostScreenStylesSheet as stylesSheet } from '../host-screen-styles'
import type { HostScreenController } from '../use-host-screen-controller'
import { ListGroup, ListRow, SectionHeader } from '../../components/list/ListGroup'
import { DrillRow, SwitchRow } from './workspace-option-rows'
import {
  WORKSPACE_OPTION_CONTROLS,
  type WorkspaceOptionHost,
  type WorkspaceOptionProps
} from './workspace-option-controls'
import {
  setSelectableSidebarSessions,
  useSelectableSidebarSessions
} from '../selectable-sidebar-sessions'
import { useThemedStyles } from '../../theme/themed-styles'

function workspaceOptionLabels(t: Translate): Record<WorkspaceViewOptionKey, string> {
  return {
    hosts: t('hostScreen.workspaceOptionsSheet.computers', 'Computers'),
    projects: t('hostScreen.workspaceOptionsSheet.projects', 'Projects'),
    groupBy: t('hostScreen.workspaceOptionsSheet.groupBy', 'Group by'),
    sortBy: t('hostScreen.workspaceOptionsSheet.sortBy', 'Sort by'),
    projectOrderBy: t('hostScreen.workspaceOptionsSheet.projectOrder', 'Project order'),
    cardLayout: t('hostScreen.workspaceOptionsSheet.cardLayout', 'Card layout'),
    cardProperties: t('hostScreen.workspaceOptionsSheet.showProperties', 'Show properties'),
    cardDisplay: t('hostScreen.workspaceOptionsSheet.cardDisplay', 'Card display'),
    hideSleepingWorkspaces: t('hostScreen.workspaceOptionsSheet.showSleeping', 'Sleeping'),
    alwaysShowDefaultBranchWorkspace: t(
      'hostScreen.workspaceOptionsSheet.exceptDefaultBranch',
      'Except default branch'
    ),
    hideDefaultBranchWorkspace: t(
      'hostScreen.workspaceOptionsSheet.showDefaultBranch',
      'Default branch'
    ),
    hideAutomationGeneratedWorkspaces: t(
      'hostScreen.workspaceOptionsSheet.showAutomationWorkspaces',
      'Automations'
    ),
    hideCliCreatedWorkspaces: t('hostScreen.workspaceOptionsSheet.showCliWorkspaces', 'CLI'),
    hideWorkspacesFromOtherDevices: t(
      'hostScreen.workspaceOptionsSheet.showOtherDevicesWorkspaces',
      'Other devices'
    ),
    hideDetachedHeadWorkspaces: t('hostScreen.workspaceOptionsSheet.showNoBranch', 'No branch')
  }
}

function workspaceSectionLabels(t: Translate): Record<WorkspaceViewSection, string | null> {
  // One "Show" per sheet: the switches. Computers and Projects, and Group by with the arrange rows,
  // are plain groups, as in Settings.
  return {
    show: null,
    group: null,
    arrange: null,
    filters: t('hostScreen.workspaceOptionsSheet.show', 'Show')
  }
}

// Group by is a row with its value, so it shares the arrange rows' group instead of heading its own.
type ShownSections = ReturnType<typeof getShownWorkspaceViewSections>

function withGroupByInArrange(sections: ShownSections): ShownSections {
  const merged: ShownSections = []
  for (const entry of sections) {
    const last = merged.at(-1)
    if (last?.section === 'group' && entry.section === 'arrange') {
      merged[merged.length - 1] = { ...last, options: [...last.options, ...entry.options] }
    } else {
      merged.push(entry)
    }
  }
  return merged
}

// Clear project filter sits where Projects does, so a sheet without that group still gets one.
function withClearProjectFilterPlace(show: boolean, sections: ShownSections): ShownSections {
  return show && sections[0]?.section !== 'show'
    ? [{ section: 'show', options: [] }, ...sections]
    : sections
}

function useWorkspaceOptionHosts(controller: HostScreenController): WorkspaceOptionHost[] {
  const t = useMobileTranslation()
  const { displayWorktrees, state } = controller
  return useMemo(() => {
    const ids = new Set<ExecutionHostId>([LOCAL_EXECUTION_HOST_ID])
    state.repoHostIdByRepoId.forEach((id) => ids.add(id))
    state.serverWorkspaces.hosts.forEach((host) => ids.add(host.hostId))
    displayWorktrees.forEach((row) => ids.add(resolveWorktreeHostId(row, state.repoHostIdByRepoId)))
    const hostLabelById = withServerHosts(
      state.hostLabelById,
      state.serverWorkspaces.hosts,
      (host) => host.label
    )
    return [...ids].map((id) => ({
      id,
      label: getTranslatedHostContextLabel(
        id,
        { hostLabelById, hostPlatform: state.hostPlatform },
        t
      )
    }))
  }, [
    displayWorktrees,
    state.repoHostIdByRepoId,
    state.serverWorkspaces.hosts,
    state.hostLabelById,
    state.hostPlatform,
    t
  ])
}

export function WorkspaceOptionsSheet({ controller }: { controller: HostScreenController }) {
  const { state } = controller
  const pager = useOptionPager<WorkspaceViewOptionKey>()
  return (
    <BottomDrawer
      visible={state.showWorkspaceOptions}
      onClose={() => state.setShowWorkspaceOptions(false)}
      onAfterClose={pager.forget}
      scrollResetKey={pager.page}
    >
      <WorkspaceOptionsContent
        controller={controller}
        pager={pager}
        onDone={() => state.setShowWorkspaceOptions(false)}
      />
    </BottomDrawer>
  )
}

// While the computer hasn't taken a change, the header says so in one word.
function pendingViewLine(settings: HostScreenController['settings'], t: Translate): string | null {
  const { pending, stale } = settings.pendingViewChanges
  if (!pending.some((change) => change.kind === 'view')) {
    return null
  }
  return stale
    ? t('hostScreen.workspaceOptionsSheet.stillSaving', 'Still saving…')
    : t('hostScreen.workspaceOptionsSheet.saving', 'Saving…')
}

// Its own component so the host list is built only while the sheet is open.
function WorkspaceOptionsContent({
  controller,
  pager,
  onDone
}: {
  controller: HostScreenController
  pager: OptionPagerControls<WorkspaceViewOptionKey>
  onDone: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const selectableSessions = useSelectableSidebarSessions()
  const { settings, state } = controller
  const hosts = useWorkspaceOptionHosts(controller)
  const optionLabels = workspaceOptionLabels(t)
  const sectionLabels = workspaceSectionLabels(t)
  const pendingLine = pendingViewLine(settings, t)
  const sections = withClearProjectFilterPlace(
    controller.showClearProjectFilter,
    withGroupByInArrange(
      getShownWorkspaceViewSections({
        groupBy: state.view.groupBy,
        hideSleepingWorkspaces: state.view.filters.hideSleepingWorkspaces,
        hideWorkspacesFromOtherDevices: state.view.filters.hideWorkspacesFromOtherDevices,
        newCardStyle: state.view.newCardStyle,
        hasRemoteHosts: hosts.some((host) => parseExecutionHostId(host.id)?.kind !== 'local'),
        projectCount: controller.sectionsResult.uniqueRepos.length,
        // Why the host's say-so: a host that keeps the filter to itself cannot apply the phone's value.
        mayHaveServerHosts:
          state.view.sharesOtherClientFilter === true && state.serverWorkspaces.hosts.length > 0
      })
    )
  ).map(({ section, options }) => ({
    section,
    options: options.map((option) => ({ ...option, label: optionLabels[option.key] }))
  }))

  const pageOption = sections
    .flatMap(({ options }) => options)
    .find((option) => option.key === pager.page)
  const pageControl = pageOption ? WORKSPACE_OPTION_CONTROLS[pageOption.key] : null
  // Back from a page returns to the main sheet; the drawer's own claim closes it from there.
  useBackClaim(
    pageOption
      ? () => {
          pager.close()
          return true
        }
      : null
  )
  const title = t('hostScreen.workspaceOptionsSheet.workspaceOptions', 'Workspace options')
  const done = { label: t('hostScreen.workspaceOptionsSheet.done', 'Done'), onPress: onDone }
  const page =
    pageOption && pageControl?.kind === 'page' ? (
      <>
        <SheetHeader
          title={pageOption.label}
          onBack={{
            label: t('hostScreen.workspaceOptionsSheet.backToOptions', 'Back to Workspace options'),
            onPress: pager.close
          }}
          trailing={done}
        />
        <pageControl.Page controller={controller} hosts={hosts} label={pageOption.label} />
      </>
    ) : null

  const main = (
    <>
      <SheetHeader
        title={title}
        subtitle={pendingLine ?? undefined}
        leading={{
          label: t('hostScreen.workspaceOptionsSheet.reset', 'Reset'),
          onPress: settings.clearFilters,
          disabled: controller.activeFilterCount === 0
        }}
        trailing={done}
      />

      {sections.map(({ section, options }, index) => {
        const sectionLabel = sectionLabels[section]
        const bareRows: ReactNode[] = []
        const framedRows: ReactNode[] = []
        for (const option of options) {
          const control = WORKSPACE_OPTION_CONTROLS[option.key]
          const props: WorkspaceOptionProps = { controller, hosts, label: option.label }
          if (control.kind === 'page') {
            framedRows.push(
              <DrillRow
                key={option.key}
                label={option.label}
                value={control.value(props, t)}
                onPress={() => pager.open(option.key)}
              />
            )
          } else {
            const target = control.framed ? framedRows : bareRows
            target.push(<control.Row key={option.key} {...props} />)
          }
        }
        if (section === 'show' && controller.showClearProjectFilter) {
          framedRows.push(
            <ListRow
              key="clearProjectFilter"
              title={t(
                'hostScreen.workspaceOptionsSheet.clearProjectFilter',
                'Clear project filter'
              )}
              onPress={() => settings.setFilter('filterRepoIds', [])}
            />
          )
        }
        return (
          <View key={section} testID={`workspace-option-section-${section}`}>
            {sectionLabel ? (
              <SectionHeader title={sectionLabel} first={index === 0} />
            ) : (
              <View style={styles.optionSectionGap} />
            )}
            {bareRows}
            {framedRows.length > 0 && (
              <ListGroup style={styles.optionGroup}>{framedRows}</ListGroup>
            )}
          </View>
        )
      })}
      <View testID="workspace-option-section-phone">
        <SectionHeader title={t('hostScreen.workspaceOptionsSheet.onThisPhone', 'On this phone')} />
        <ListGroup style={styles.optionGroup}>
          <SwitchRow
            label={t('hostScreen.workspaceOptionsSheet.selectSessions', 'Select sessions')}
            subtitle={t(
              'hostScreen.workspaceOptionsSheet.selectSessionsDetail',
              'Taller rows you can tap to open that session.'
            )}
            value={selectableSessions}
            onChange={setSelectableSidebarSessions}
          />
        </ListGroup>
      </View>
    </>
  )

  return <OptionPager pager={pager} main={main} page={page} />
}
