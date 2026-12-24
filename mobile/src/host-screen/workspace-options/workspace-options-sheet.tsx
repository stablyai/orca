import type { ReactNode } from 'react'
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
  getShownWorkspaceViewSections,
  type WorkspaceViewOptionKey,
  type WorkspaceViewSection
} from '../../../../src/shared/workspace-view/workspace-view-options'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { hostScreenStylesSheet as stylesSheet } from '../host-screen-styles'
import type { HostScreenController } from '../use-host-screen-controller'
import { ListGroup, ListRow, SectionHeader } from '../../components/list/ListGroup'
import { DrillRow, SwitchRow } from './workspace-option-rows'
import { WORKSPACE_OPTION_CONTROLS, type WorkspaceOptionProps } from './workspace-option-controls'
import { useHostWorkspaceOptionsModel, type WorkspaceOptionsModel } from './workspace-options-model'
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

export function WorkspaceOptionsSheet({ controller }: { controller: HostScreenController }) {
  const { state } = controller
  return (
    <WorkspaceOptionsDrawer
      controller={controller}
      visible={state.showWorkspaceOptions}
      onClose={() => state.setShowWorkspaceOptions(false)}
    />
  )
}

/** The Workspace options sheet over any list's view: a desktop's, or Home's own. */
export function WorkspaceOptionsDrawer(
  props: {
    visible: boolean
    onClose: () => void
  } & ({ model: WorkspaceOptionsModel } | { controller: HostScreenController })
) {
  const pager = useOptionPager<WorkspaceViewOptionKey>()
  return (
    <BottomDrawer
      visible={props.visible}
      onClose={props.onClose}
      onAfterClose={pager.forget}
      scrollResetKey={pager.page}
    >
      {'controller' in props ? (
        <HostOptionsContent controller={props.controller} pager={pager} onDone={props.onClose} />
      ) : (
        <WorkspaceOptionsContent model={props.model} pager={pager} onDone={props.onClose} />
      )}
    </BottomDrawer>
  )
}

// Its own component so the host list is built only while the sheet is open.
function HostOptionsContent({
  controller,
  ...props
}: {
  controller: HostScreenController
  pager: OptionPagerControls<WorkspaceViewOptionKey>
  onDone: () => void
}) {
  const model = useHostWorkspaceOptionsModel(controller)
  return <WorkspaceOptionsContent model={model} {...props} />
}

function WorkspaceOptionsContent({
  model,
  pager,
  onDone
}: {
  model: WorkspaceOptionsModel
  pager: OptionPagerControls<WorkspaceViewOptionKey>
  onDone: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const selectableSessions = useSelectableSidebarSessions()
  const { settings, view } = model
  const optionLabels = workspaceOptionLabels(t)
  const sectionLabels = workspaceSectionLabels(t)
  const sections = withClearProjectFilterPlace(
    model.showClearProjectFilter,
    withGroupByInArrange(
      getShownWorkspaceViewSections({
        groupBy: view.groupBy,
        hideSleepingWorkspaces: view.filters.hideSleepingWorkspaces,
        hideWorkspacesFromOtherDevices: view.filters.hideWorkspacesFromOtherDevices,
        newCardStyle: view.newCardStyle,
        hasRemoteHosts: model.hostFilter.hasRemote,
        projectCount: model.uniqueRepos.length,
        mayHaveServerHosts: model.mayHaveServerHosts,
        supportsCardDisplayOptions: false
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
        <pageControl.Page model={model} label={pageOption.label} />
      </>
    ) : null

  const main = (
    <>
      <SheetHeader
        title={title}
        subtitle={model.pendingLine ?? undefined}
        leading={{
          label: t('hostScreen.workspaceOptionsSheet.reset', 'Reset'),
          onPress: settings.clearFilters,
          disabled: model.activeFilterCount === 0
        }}
        trailing={done}
      />

      {sections.map(({ section, options }, index) => {
        const sectionLabel = sectionLabels[section]
        const bareRows: ReactNode[] = []
        const framedRows: ReactNode[] = []
        for (const option of options) {
          const control = WORKSPACE_OPTION_CONTROLS[option.key]
          const props: WorkspaceOptionProps = { model, label: option.label }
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
        if (section === 'show' && model.showClearProjectFilter) {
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
