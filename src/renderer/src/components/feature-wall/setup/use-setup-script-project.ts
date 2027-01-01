import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { isSameRepoTarget } from '@/store/repos/repo-host-identity'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { getRepoExecutionHostId, parseExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'

/** Settings' "this computer" lists every project that is not on a paired server. */
export function isRepoInHostScope(repo: Repo, { target }: SettingsHostScope): boolean {
  const hostId = getRepoExecutionHostId(repo)
  return target.kind === 'environment'
    ? hostId === getRuntimeTargetHostId(target)
    : parseExecutionHostId(hostId)?.kind !== 'runtime'
}

/** The project whose setup script the guide shows: `pickedRepo`, unless unsaved text or a running save holds another. */
export function useSetupScriptProject(
  pickedRepo: Repo | null,
  hostScope: SettingsHostScope | undefined,
  savingRepo: Repo | null
): {
  repo: Repo | null
  /** No longer listed on its host, so nothing can be saved there. */
  isGone: boolean
  /** Unsaved text for another project than the picked one. */
  isHeld: boolean
  setupScript: string
  hostLabel: string
  pickedHostLabel: string
  projectLine: string
  type: (text: string) => void
  dropTyped: () => void
} {
  const t = useTranslate()
  const repos = useAppStoreKey('repos')
  /** `text` is null while the field, still held, shows the stored script again. */
  const [typed, setTyped] = useState<{ repo: Repo; text: string | null } | null>(null)

  const heldRepo = typed?.repo ?? savingRepo
  const listedRepo = heldRepo && repos.find((entry) => isSameRepoTarget(entry, heldRepo))
  const repo = listedRepo ?? typed?.repo ?? pickedRepo
  const isGone = typed !== null && !listedRepo
  const isHeld = Boolean(typed && repo && !(pickedRepo && isSameRepoTarget(pickedRepo, repo)))
  const storedScript = repo?.hookSettings?.scripts?.setup?.trim() ?? ''
  const typedText = typed && (isGone || typed.text !== storedScript) ? typed.text : null
  if (typed && typedText === null) {
    // While another project is picked, letting go here would put the next key into that one.
    const keepsField = isHeld && !isGone
    if (!keepsField || typed.text !== null) {
      setTyped(keepsField ? { ...typed, text: null } : null)
    }
  }

  const hostLabel = useAppStoreFields(EXECUTION_HOST_LABEL_FIELDS, (state) =>
    repo ? selectExecutionHostDisplayLabel(state, getRepoExecutionHostId(repo), { t }) : ''
  )
  const pickedHostLabel = useAppStoreFields(EXECUTION_HOST_LABEL_FIELDS, (state) =>
    selectExecutionHostDisplayLabel(
      state,
      pickedRepo
        ? getRepoExecutionHostId(pickedRepo)
        : getRuntimeTargetHostId(hostScope?.target ?? { kind: 'local' }),
      { t }
    )
  )
  const names = { project: repo?.displayName ?? '', host: hostLabel }
  const projectLine = isGone
    ? t(
        'setupGuide.setupScript.unsavedGone',
        'Unsaved script for {{project}}, which is no longer available on {{host}}.',
        names
      )
    : isHeld && typedText !== null
      ? t(
          'setupGuide.setupScript.unsavedFor',
          'Unsaved script for {{project}} on {{host}}. {{other}} shows after you save or discard it.',
          {
            ...names,
            other: pickedRepo ? `${pickedRepo.displayName} (${pickedHostLabel})` : pickedHostLabel
          }
        )
      : t('setupGuide.setupScript.project', 'For {{project}} on {{host}}', names)

  return {
    repo,
    isGone,
    isHeld,
    setupScript: typedText ?? storedScript,
    hostLabel,
    pickedHostLabel,
    projectLine,
    type: (text) => {
      if (repo) {
        setTyped({ repo, text })
      }
    },
    dropTyped: () => setTyped(null)
  }
}
