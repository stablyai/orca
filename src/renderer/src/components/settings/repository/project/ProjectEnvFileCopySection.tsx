import { useEffect, useState } from 'react'
import { FileCog, FileText, Folder } from 'lucide-react'
import { toast } from 'sonner'
import type { Project, ProjectUpdateArgs } from '../../../../../../shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../../shared/execution-host/execution-host'
import { shouldIncludeQuickOpenPath } from '../../../../../../shared/quick-open/quick-open-filter'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import { getRepositoryGitWorktreeSearchMetadata } from '../worktrees/repository-git-worktree-search-entries'
import { SettingsGroup, SettingsGroupSubsection } from '../../section-layout/SettingsGroup'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'

type ProjectEnvFileCopySectionProps = {
  repo: Repo
  project: Project | null
  updateProject?: (
    projectId: string,
    updates: ProjectUpdateArgs['updates']
  ) => void | Promise<unknown>
  forceVisible?: boolean
}

type EnvFileListState = {
  requestKey: string
  /** Null while the listing is in flight or after a read failure. */
  paths: string[] | null
}

/** Matches the main-process copy filter: files named .env* at any depth, in folders the copy walk enters. */
function isCopiedEnvFilePath(relPath: string): boolean {
  const name = relPath.split('/').pop() ?? ''
  return name.startsWith('.env') && shouldIncludeQuickOpenPath(relPath)
}

type EnvFileDirNode = { kind: 'dir'; name: string; children: EnvFileTreeNode[] }
type EnvFileTreeNode = EnvFileDirNode | { kind: 'file'; name: string; path: string }

/** Fold the sorted flat path list into an outline; folder nodes group the .env* leaves. */
function buildEnvFileTree(relPaths: readonly string[]): EnvFileTreeNode[] {
  const root: EnvFileTreeNode[] = []
  for (const relPath of relPaths) {
    const segments = relPath.split('/')
    let siblings = root
    for (let index = 0; index < segments.length - 1; index += 1) {
      const name = segments[index]
      const existing = siblings.find(
        (node): node is EnvFileDirNode => node.kind === 'dir' && node.name === name
      )
      if (existing) {
        siblings = existing.children
      } else {
        const dir: EnvFileDirNode = { kind: 'dir', name, children: [] }
        siblings.push(dir)
        siblings = dir.children
      }
    }
    siblings.push({ kind: 'file', name: segments.at(-1) ?? '', path: relPath })
  }
  return root
}

function EnvFileTreeBranch({ nodes }: { nodes: readonly EnvFileTreeNode[] }): React.JSX.Element {
  return (
    <ul className="list-none">
      {nodes.map((node) =>
        node.kind === 'dir' ? (
          <li key={node.name}>
            <div className="flex items-center gap-1.5 py-0.5 text-[11px] text-muted-foreground">
              <Folder className="size-3.5 shrink-0" />
              <span className="min-w-0 truncate font-mono">{node.name}</span>
            </div>
            <div className="ml-2 border-l border-border/50 pl-2">
              <EnvFileTreeBranch nodes={node.children} />
            </div>
          </li>
        ) : (
          <li key={node.path}>
            <div
              title={node.path}
              className="flex items-center gap-1.5 py-0.5 font-mono text-[11px] text-foreground/80"
            >
              <FileText className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 truncate">{node.name}</span>
            </div>
          </li>
        )
      )}
    </ul>
  )
}

export function ProjectEnvFileCopySection({
  repo,
  project,
  updateProject,
  forceVisible = false
}: ProjectEnvFileCopySectionProps): React.JSX.Element | null {
  const t = useTranslate()
  const requestKey = `${repo.path}\n${repo.connectionId ?? ''}`
  const [envFileList, setEnvFileList] = useState<EnvFileListState>(() => ({
    requestKey,
    paths: null
  }))

  // Only local repos may inspect this filesystem; focused host is not ownership evidence.
  const canListEnvFiles = getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
  useEffect(() => {
    if (!canListEnvFiles) {
      return
    }
    let cancelled = false
    void window.api.fs
      .listFiles({
        // The server-side name filter keeps the payload near the copy set; the client filter matches the copy rule.
        rootPath: repo.path,
        includeIgnored: true,
        nameFilter: '.env'
      })
      .then((paths) => {
        if (cancelled) {
          return
        }
        setEnvFileList({
          requestKey,
          paths: paths.filter(isCopiedEnvFilePath).sort()
        })
      })
      .catch(() => {
        // The listing is optional; the toggle stays usable after a read failure.
      })
    return () => {
      cancelled = true
    }
  }, [canListEnvFiles, repo.path, requestKey])

  if (!project || !updateProject) {
    return null
  }

  const checked = project.config?.copyEnvFiles === true
  // Same descriptor as the pane's outer search gate, so translated queries match both.
  const [searchEntry] = getRepositoryGitWorktreeSearchMetadata(repo, t).envFiles
  const title = t('settings.project.envFiles.title', 'Copy .env files')
  const description = t(
    'settings.project.envFiles.descriptionShort',
    'Copy all .env* files in the primary checkout, at any depth, into each new worktree.'
  )
  const envFilePaths =
    canListEnvFiles && envFileList.requestKey === requestKey ? envFileList.paths : null

  const handleToggle = (): void => {
    // Spread the latest stored config so the toggle cannot revert concurrent edits.
    const latestConfig =
      useAppStore.getState().projects.find((entry) => entry.id === project.id)?.config ??
      project.config
    void Promise.resolve(
      updateProject(project.id, {
        config: { ...latestConfig, copyEnvFiles: !checked }
      })
    ).then((result) => {
      if (result === false) {
        toast.error(
          t('settings.project.envFiles.saveFailed', 'Could not save the setting. Try again.')
        )
      }
    })
  }

  return (
    <SearchableSetting
      title={searchEntry.title}
      description={searchEntry.description}
      keywords={[...(searchEntry.keywords ?? []), '.env', 'env files']}
      forceVisible={forceVisible}
    >
      <SettingsGroup
        title={
          <span className="inline-flex items-center gap-2">
            <FileCog className="size-4 text-muted-foreground" />
            {title}
          </span>
        }
        description={description}
      >
        <SettingsSwitchRow
          label={t('settings.project.envFiles.copyRow', 'Copy into new worktrees')}
          description={t(
            'settings.project.envFiles.copyRowDescription',
            'Files that the branch already carries are kept as they are.'
          )}
          checked={checked}
          onChange={handleToggle}
        />
        {envFilePaths ? (
          <SettingsGroupSubsection
            title={t('settings.project.envFiles.listTitle', 'Env files in the primary checkout')}
            action={
              <span className="text-[11px] text-muted-foreground">
                {envFilePaths.length === 1
                  ? t('settings.project.envFiles.fileCountOne', '1 file')
                  : t('settings.project.envFiles.fileCountMany', '{{value0}} files', {
                      value0: envFilePaths.length
                    })}
              </span>
            }
          >
            {envFilePaths.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {t(
                  'settings.project.envFiles.emptyState',
                  'No .env* files found in the primary checkout.'
                )}
              </p>
            ) : (
              <div className="pb-1">
                <EnvFileTreeBranch nodes={buildEnvFileTree(envFilePaths)} />
              </div>
            )}
          </SettingsGroupSubsection>
        ) : null}
      </SettingsGroup>
    </SearchableSetting>
  )
}
