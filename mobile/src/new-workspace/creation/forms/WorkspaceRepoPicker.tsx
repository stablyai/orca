import type { MobileComposerCreateSelection } from '../../source-selection/mobile-composer-source-types'
import { useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, View, Text, TextInput } from 'react-native'
import { useQuery } from '@tanstack/react-query'
import { createOrcaQueryClient } from '../../../query/orca-query-client'
import * as z from 'zod'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../src/shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../../src/shared/file-access/cross-platform-path'
import { ChevronDown, GitFork } from 'lucide-react-native'
import { AutoHeight } from '../../../components/motion/AutoHeight'
import { DisclosureChevron } from '../../../components/list/DisclosureChevron'
import {
  LIST_LEADING_INSET,
  LIST_ROW_PADDING,
  ListGroup,
  ListRow
} from '../../../components/list/ListGroup'
import { MobileSwitch } from '../../../components/controls/MobileSwitch'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { spacing, type, radii } from '../../../theme/mobile-theme'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { MobileWorkspaceRepo } from './new-worktree-modal-types'
import type { RepoChoices } from '../workspace-create-params'

const setups = z.object({
  setups: z.array(
    z.object({ repoId: z.string(), projectId: z.string(), hostId: z.string().nullish() })
  )
})
const catalog = z.object({
  projects: z.array(
    z.object({
      id: z.string(),

      members: z
        .array(
          z.object({
            id: z.string(),
            displayName: z.string(),
            kind: z.string(),
            sourcePath: z.string().optional(),
            repoId: z.string().optional(),
            defaultBaseBranch: z.string().optional()
          })
        )
        .optional()
    })
  )
})
type Choice = { included: boolean; base: string }
type Choices = Map<string, Choice>

export function useWorkspaceRepos(
  visible: boolean,
  client: RpcClient | null,
  hostId: string | undefined,
  repo: MobileWorkspaceRepo | null,
  supported: boolean | undefined,
  source: MobileComposerCreateSelection | null | undefined,
  lockAutoSelection: () => void
) {
  const hasSource =
    source?.kind === 'branch' ||
    (source?.kind === 'work-item' &&
      (!!source.baseBranch ||
        (source.item.provider !== 'linear' &&
          (source.item.type === 'pr' || source.item.type === 'mr'))))
  // The form remounts on each opening. Keep visited hosts and edits until then, even across group switches.
  const [catalogs] = useState(createOrcaQueryClient)
  useEffect(() => {
    if (!visible) {
      catalogs.clear()
    }
  }, [catalogs, visible])
  const [edits, setEdits] = useState(() => new Map<string, Choices>())
  const exec = repo ? getRepoExecutionHostId(repo) : null
  const queryKey = ['create-repos', hostId, exec]
  const query = useQuery(
    {
      queryKey,
      enabled: false,
      retry: false,
      gcTime: Infinity,
      queryFn: async () => {
        if (!client) {
          return null
        }
        const [reply, host] = await Promise.all([
          client.sendRequest('project.list', { deferInlineIcons: true }),
          client.sendRequest('projectHostSetup.list', {})
        ])
        if (!host.ok) {
          throw new Error(host.error.message)
        }
        if (!reply.ok) {
          throw new Error(reply.error.message)
        }
        return {
          projects: catalog.parse(reply.result).projects,
          setups: setups.parse(host.result).setups
        }
      }
    },
    catalogs
  )
  const members = useMemo(() => {
    if (!repo || supported === false || !query.data) {
      return []
    }
    const matches = query.data.setups.filter(
      (row) => row.repoId === repo.id && (!row.hostId || row.hostId === LOCAL_EXECUTION_HOST_ID)
    )
    const setup = matches.find((row) => row.hostId === LOCAL_EXECUTION_HOST_ID) ?? matches[0]
    const project = query.data.projects.find((p) => p.id === setup?.projectId)
    const git = project?.members?.filter((m) => m.kind === 'git') ?? []
    if (!git.length || (repo.kind !== 'folder' && git.length === 1)) {
      return []
    }
    const sorted = git
      .map((m) => ({
        ...m,
        anchor:
          m.repoId === repo.id ||
          (!!m.sourcePath &&
            normalizeRuntimePathForComparison(m.sourcePath) ===
              normalizeRuntimePathForComparison(repo.path))
      }))
      .sort((a, b) => Number(b.anchor) - Number(a.anchor))
    return repo.kind === 'folder' || sorted[0]?.anchor ? sorted : []
  }, [query.data, repo, supported])
  const pickerKey = JSON.stringify([queryKey, repo?.id])
  const scope = JSON.stringify([pickerKey, members.map((m) => [m.id, m.anchor])])
  const choices = edits.get(scope) ?? new Map<string, Choice>()
  const rows = members.map((m) => ({
    ...m,
    ...(choices.get(m.id) ?? { included: true, base: '' })
  }))
  const picked = rows.filter((m) => m.included)
  const params: RepoChoices | undefined = choices.size
    ? {
        selectedGitMemberIds: picked.map((m) => m.id),
        memberBaseBranches: Object.fromEntries(
          picked
            .filter((m) => m.base.trim() && !(m.anchor && hasSource))
            .map((m) => [m.id, m.base.trim()])
        )
      }
    : undefined
  function edit(id: string, choice: Choice) {
    lockAutoSelection()
    setEdits((previous) =>
      new Map(previous).set(scope, new Map(previous.get(scope)).set(id, choice))
    )
  }
  return {
    scope: pickerKey,
    available: !!client && !!repo && supported === true,
    loaded: !!query.data,
    hasSource,
    rows,
    params,
    count: picked.length,
    edit,
    pending: query.isLoading,
    error: query.isError && !query.data,
    load: query.refetch
  }
}

export function WorkspaceRepoPicker({
  selection,
  disabled
}: {
  disabled: boolean
  selection: ReturnType<typeof useWorkspaceRepos>
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const [expanded, setExpanded] = useState(false)
  const { rows, edit, count, hasSource } = selection
  const title = t('workspaceRepos.title', 'Repos')
  const leading = <GitFork size={18} color={colors.textSecondary} />
  if (selection.pending) {
    return <ListRow title={title} leading={leading} accessory={<ActivityIndicator />} />
  }
  if (selection.error) {
    return (
      <ListRow
        leading={leading}
        wrapTitle
        title={t('workspaceRepos.load', 'Could not load repos. Creating uses project defaults.')}
        value={t('workspaceRepos.retry', 'Retry')}
        disabled={disabled}
        onPress={() => void selection.load()}
      />
    )
  }
  if (!selection.loaded) {
    return (
      <ListRow
        title={title}
        leading={leading}
        picker
        disabled={disabled}
        onPress={() => {
          setExpanded(true)
          void selection.load()
        }}
      />
    )
  }
  if (!rows.length) {
    return (
      <ListRow
        title={title}
        leading={leading}
        value={t('workspaceRepos.defaults', 'Project defaults')}
      />
    )
  }
  return (
    <>
      <ListRow
        title={title}
        leading={leading}
        value={count === rows.length ? String(count) : `${count}/${rows.length}`}
        disabled={disabled}
        expanded={expanded}
        accessory={
          <DisclosureChevron expanded={expanded} collapsedDeg={-90} expandedDeg={0}>
            <ChevronDown size={15} color={colors.textMuted} strokeWidth={2.2} />
          </DisclosureChevron>
        }
        onPress={() => setExpanded((open) => !open)}
      />
      <AutoHeight open={expanded}>
        <ListGroup style={{ marginLeft: LIST_LEADING_INSET - LIST_ROW_PADDING }}>
          {rows.map((m) => {
            const required = m.anchor || (m.included && count === 1)
            return (
              <View key={m.id}>
                <ListRow
                  title={m.displayName}
                  accessory={
                    m.anchor ? undefined : (
                      <MobileSwitch
                        disabled={disabled || required}
                        accessibilityLabel={m.displayName}
                        value={m.included}
                        onValueChange={(included) => edit(m.id, { included, base: m.base })}
                      />
                    )
                  }
                />
                {m.included && !(m.anchor && hasSource) ? (
                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: spacing.sm,
                      paddingHorizontal: LIST_ROW_PADDING,
                      paddingBottom: spacing.md
                    }}
                  >
                    <Text style={{ ...type.rowSubtitle, color: colors.textSecondary }}>
                      {t('workspaceRepos.baseLabel', 'Base')}
                    </Text>
                    <TextInput
                      accessibilityLabel={t('workspaceRepos.base', 'Base branch for {{repo}}', {
                        repo: m.displayName
                      })}
                      value={m.base}
                      placeholder={
                        m.defaultBaseBranch || t('workspaceRepos.default', 'Default branch')
                      }
                      placeholderTextColor={colors.textMuted}
                      editable={!disabled}
                      maxLength={256}
                      autoCapitalize="none"
                      autoCorrect={false}
                      onChangeText={(base) => edit(m.id, { included: true, base })}
                      style={{
                        ...type.rowValue,
                        flex: 1,
                        backgroundColor: colors.translucentFill,
                        borderRadius: radii.control,
                        paddingHorizontal: spacing.md,
                        color: colors.textPrimary,
                        paddingVertical: spacing.sm
                      }}
                    />
                  </View>
                ) : undefined}
              </View>
            )
          })}
        </ListGroup>
      </AutoHeight>
    </>
  )
}
