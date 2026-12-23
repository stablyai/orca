import { useMemo, useState } from 'react'
import { ChevronRight, FolderTree, SlidersHorizontal } from 'lucide-react'
import { useShallow } from '@/store/shallow'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../shared/execution-host/execution-host'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../ui/collapsible'
import { getSettingsProjectNameSuffixes } from './settings-checkout-list'
import {
  getSettingsSetupCheckoutKey,
  type SettingsProjectHostSelection
} from './settings-project-list'
import { selectSettingsCheckoutHostLabel } from './use-settings-checkout-labels'
import { SettingsProjectNavRow, type SettingsProjectNavSection } from './SettingsProjectNavRow'
import {
  buildSettingsProjectGroupAncestors,
  getSettingsProjectNavPaddingStart,
  type SettingsProjectGroupScriptsEntry,
  type SettingsProjectGroupTreeNode,
  type SettingsProjectTreeNode
} from './settings-project-tree'

/** Local collapse state for Settings project groups; starts expanded and never mutates sidebar isCollapsed. */
export function useSettingsProjectGroupCollapse(
  projectTree: readonly SettingsProjectTreeNode[],
  activeSectionId: string,
  revealRequestTick: number,
  activeCheckout?: ProjectHostSetup
) {
  const checkoutKey = activeCheckout && getSettingsSetupCheckoutKey(activeCheckout)
  const [collapsedGroupIds, setCollapsedGroupIds] = useState<ReadonlySet<string>>(() => new Set())
  const [revealedTarget, setRevealedTarget] = useState({
    sectionId: activeSectionId,
    tick: revealRequestTick,
    checkoutKey
  })
  const ancestorsBySectionId = useMemo(
    () => buildSettingsProjectGroupAncestors(projectTree),
    [projectTree]
  )

  const revealSection = (sectionId: string): void => {
    const ancestors = ancestorsBySectionId.get(sectionId)
    if (!ancestors?.some((groupId) => collapsedGroupIds.has(groupId))) {
      return
    }
    setCollapsedGroupIds((previous) => {
      const next = new Set(previous)
      for (const groupId of ancestors) {
        next.delete(groupId)
      }
      return next
    })
  }

  if (
    activeSectionId !== revealedTarget.sectionId ||
    revealRequestTick !== revealedTarget.tick ||
    checkoutKey !== revealedTarget.checkoutKey
  ) {
    setRevealedTarget({ sectionId: activeSectionId, tick: revealRequestTick, checkoutKey })
    revealSection(activeSectionId)
  }

  const toggleGroup = (groupId: string): void => {
    setCollapsedGroupIds((previous) => {
      const next = new Set(previous)
      if (next.has(groupId)) {
        next.delete(groupId)
      } else {
        next.add(groupId)
      }
      return next
    })
  }

  return { collapsedGroupIds, toggleGroup, revealSection }
}

export function useSettingsProjectSuffixes(
  repoSections: readonly SettingsProjectNavSection[]
): ReadonlyMap<string, string> {
  const t = useTranslate()
  const sameNameProjects = useMemo(() => {
    const titleCounts = new Map<string, number>()
    for (const { title } of repoSections) {
      titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1)
    }
    return repoSections.flatMap(({ id, title, project }) => {
      if ((titleCounts.get(title) ?? 0) < 2 || !project) {
        return []
      }
      const setup = project.setups.find((entry) => entry.repoId === project.representativeRepoId)
      return setup ? [{ id, title, setup }] : []
    })
  }, [repoSections])
  const sameNameHosts = useAppStore(
    useShallow((state) =>
      sameNameProjects.map(({ setup }) => selectSettingsCheckoutHostLabel(state, setup, t))
    )
  )
  return useMemo(
    () =>
      getSettingsProjectNameSuffixes(
        sameNameProjects.map((entry, index) => ({ ...entry, host: sameNameHosts[index] }))
      ),
    [sameNameHosts, sameNameProjects]
  )
}

type SettingsProjectGroupNavProps = {
  nodes: readonly SettingsProjectTreeNode[]
  collapsedGroupIds: ReadonlySet<string>
  onToggleGroup: (groupId: string) => void
  activeSectionId: string
  activeCheckout?: ProjectHostSetup
  revealRequestTick: number
  projectSuffixes: ReadonlyMap<string, string>
  navItemClassName: (active: boolean) => string
  onSelectSection: (sectionId: string, checkout?: SettingsProjectHostSelection) => void
}

function SettingsProjectGroupScriptsRow({
  entry,
  showHostSuffix,
  depth,
  active,
  navItemClassName,
  onSelectSection
}: {
  entry: SettingsProjectGroupScriptsEntry
  showHostSuffix: boolean
  depth: number
  active: boolean
  navItemClassName: (active: boolean) => string
  onSelectSection: (sectionId: string, checkout?: SettingsProjectHostSelection) => void
}): React.JSX.Element {
  const t = useTranslate()
  const hostId = getRepoExecutionHostId(entry.group)
  const isRemoteHost = hostId !== LOCAL_EXECUTION_HOST_ID
  const hostLabel = useAppStore((state) =>
    isRemoteHost || showHostSuffix ? selectExecutionHostDisplayLabel(state, hostId, { t }) : null
  )
  const pathTooltip = entry.group.parentPath
    ? isRemoteHost && hostLabel
      ? `${hostLabel}:${entry.group.parentPath}`
      : entry.group.parentPath
    : undefined

  return (
    <button
      type="button"
      aria-current={active ? 'page' : undefined}
      data-current={active ? 'true' : undefined}
      onClick={() => onSelectSection(entry.sectionId)}
      style={{ paddingInlineStart: getSettingsProjectNavPaddingStart(depth) }}
      className={navItemClassName(active)}
      title={pathTooltip}
    >
      <SlidersHorizontal className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 truncate">
        {t('settings.projects.scripts', 'Scripts')}
        {showHostSuffix && hostLabel ? (
          <span className="font-normal text-muted-foreground"> ({hostLabel})</span>
        ) : null}
      </span>
    </button>
  )
}

function SettingsProjectGroupRow({
  node,
  ...shared
}: Omit<SettingsProjectGroupNavProps, 'nodes'> & {
  node: SettingsProjectGroupTreeNode
}): React.JSX.Element {
  const t = useTranslate()
  const hostId = getRepoExecutionHostId(node.group)
  const isRemoteHost = hostId !== LOCAL_EXECUTION_HOST_ID
  const remoteHostLabel = useAppStore((state) =>
    isRemoteHost ? selectExecutionHostDisplayLabel(state, hostId, { t }) : null
  )
  const hasChildren = node.scriptsEntries.length > 0 || node.children.length > 0
  const open = !shared.collapsedGroupIds.has(node.group.id)
  const groupTitle = remoteHostLabel ? `${node.group.name} (${remoteHostLabel})` : node.group.name
  const paddingInlineStart = getSettingsProjectNavPaddingStart(node.depth)
  const headerContent = (
    <>
      <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
        <FolderTree className="size-3" aria-hidden />
      </span>
      <span className="min-w-0 flex-1 truncate">
        {node.group.name}
        {remoteHostLabel ? (
          <span className="font-normal text-muted-foreground"> ({remoteHostLabel})</span>
        ) : null}
      </span>
    </>
  )

  if (!hasChildren) {
    return (
      <div
        style={{ paddingInlineStart }}
        className="flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-left text-[13px] font-semibold text-worktree-sidebar-foreground"
        title={groupTitle}
      >
        {headerContent}
      </div>
    )
  }

  return (
    <Collapsible open={open} onOpenChange={() => shared.onToggleGroup(node.group.id)}>
      <CollapsibleTrigger asChild>
        <button
          type="button"
          style={{ paddingInlineStart }}
          className={cn(
            shared.navItemClassName(false),
            'pe-0 font-semibold text-worktree-sidebar-foreground'
          )}
          title={groupTitle}
        >
          {headerContent}
          <span className="flex h-5 w-6 shrink-0 items-center justify-center text-muted-foreground">
            <ChevronRight
              className={cn('size-3 transition-transform duration-150', open && 'rotate-90')}
              aria-hidden
            />
          </span>
        </button>
      </CollapsibleTrigger>
      {open ? (
        <CollapsibleContent className="mt-1">
          <div className="space-y-1">
            {node.scriptsEntries.map((entry) => (
              <SettingsProjectGroupScriptsRow
                key={entry.sectionId}
                entry={entry}
                showHostSuffix={node.scriptsEntries.length > 1}
                depth={node.depth + 1}
                active={shared.activeSectionId === entry.sectionId}
                navItemClassName={shared.navItemClassName}
                onSelectSection={shared.onSelectSection}
              />
            ))}
            <SettingsProjectGroupNav nodes={node.children} {...shared} />
          </div>
        </CollapsibleContent>
      ) : null}
    </Collapsible>
  )
}

export function SettingsProjectGroupNav({
  nodes,
  ...shared
}: SettingsProjectGroupNavProps): React.JSX.Element {
  return (
    <>
      {nodes.map((node) =>
        node.kind === 'group' ? (
          <SettingsProjectGroupRow key={`group:${node.group.id}`} node={node} {...shared} />
        ) : (
          <SettingsProjectNavRow
            key={node.section.project?.selectionKey ?? node.section.id}
            section={node.section}
            depth={node.depth}
            revealRequestTick={shared.revealRequestTick}
            checkoutRepos={node.checkoutRepos}
            suffix={shared.projectSuffixes.get(node.section.id)}
            active={shared.activeSectionId === node.section.id}
            activeCheckout={
              shared.activeSectionId === node.section.id ? shared.activeCheckout : undefined
            }
            navItemClassName={shared.navItemClassName}
            onSelectSection={shared.onSelectSection}
          />
        )
      )}
    </>
  )
}
