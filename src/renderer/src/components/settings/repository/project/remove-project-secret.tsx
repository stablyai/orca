import { toast } from 'sonner'
import { errorMessage } from '#shared/errors/error-message'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Project, ProjectUpdateArgs } from '#shared/project/project-types'
import { getIntlLocaleForCopy } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { ConfirmationDialogContextValue } from '@/lib/confirmation/confirmation-dialog-context'
import {
  deleteProjectSecretBinding,
  isProjectSecretsMethodUnsupportedError
} from '@/lib/project-secrets/project-secret-host-client'
import { isRuntimeHostKnownUnreachable } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { useAppStore } from '@/store'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { HostNamesInText, hostNameSlot } from '../../host-scope/HostNamesInText'

export type ProjectSecretComputer = {
  id: ExecutionHostId
  label: string
  isRemote: boolean
}

function isOffline({ id }: ProjectSecretComputer): boolean {
  const host = parseExecutionHostId(id)
  return (
    host?.kind === 'runtime' &&
    isRuntimeHostKnownUnreachable(readRuntimeHostStatusEntry(host.environmentId)?.snapshot)
  )
}

/** Names up to three computers; from four, the first two and a number. */
function listComputers(t: Translate, computers: readonly ProjectSecretComputer[]): string {
  const shown = computers.length > 3 ? computers.slice(0, 2) : computers
  const items = shown.map(({ isRemote }, index) =>
    isRemote ? hostNameSlot(index) : t('settings.project.secrets.removeHere', 'this computer')
  )
  if (shown.length < computers.length) {
    items.push(
      t('settings.project.secrets.removeMore', '{{count}} more', {
        count: computers.length - shown.length
      })
    )
  }
  const locale = getIntlLocaleForCopy('settings.project.secrets.removeDeletes')
  // British English lists without a comma before "and".
  return new Intl.ListFormat(locale.startsWith('en') ? 'en-GB' : locale).format(items)
}

function RemovalComputers({
  t,
  reached,
  offline
}: {
  t: Translate
  reached: readonly ProjectSecretComputer[]
  offline: readonly ProjectSecretComputer[]
}): React.JSX.Element {
  return (
    <>
      <span className="block">
        <HostNamesInText
          text={t(
            'settings.project.secrets.removeDeletes',
            'Any saved value is deleted on {{computers}}',
            { computers: listComputers(t, reached) }
          )}
          names={reached.map(({ label }) => label)}
        />
      </span>
      {offline.length > 0 ? (
        <span className="block">
          <HostNamesInText
            text={t('settings.project.secrets.removeOffline', 'Offline: {{computers}}', {
              computers: listComputers(t, offline)
            })}
            names={offline.map(({ label }) => label)}
          />
        </span>
      ) : null}
    </>
  )
}

/** Asks, then removes the secret and its values on the computers the question named. True once it is removed. */
export async function removeProjectSecret({
  t,
  confirm,
  project,
  name,
  computers,
  pickedId,
  updateProject
}: {
  t: Translate
  confirm: ConfirmationDialogContextValue
  project: Project
  name: string
  computers: readonly ProjectSecretComputer[]
  pickedId: ExecutionHostId
  updateProject: (
    projectId: string,
    updates: ProjectUpdateArgs['updates']
  ) => void | Promise<unknown>
}): Promise<boolean> {
  const removeFailed = (): boolean => {
    toast.error(
      t('settings.project.secrets.removeFailed', 'Could not remove secret {{name}}. Try again.', {
        name
      })
    )
    return false
  }
  const offline = computers.filter(isOffline)
  // The picked computer saves the list first, so nothing can be removed without it.
  if (offline.some(({ id }) => id === pickedId)) {
    return removeFailed()
  }
  const reached = computers.filter((computer) => !offline.includes(computer))
  const confirmed = await confirm({
    title: t('settings.project.secrets.removeTitle', 'Remove {{name}}?', { name }),
    description: <RemovalComputers t={t} reached={reached} offline={offline} />,
    confirmLabel: t('common.remove', 'Remove'),
    confirmVariant: 'destructive',
    ignoresOpeningGesture: 'buttons'
  })
  if (!confirmed) {
    return false
  }
  try {
    const latestConfig =
      useAppStore.getState().projects.find((entry) => entry.id === project.id)?.config ??
      project.config
    const existing = latestConfig?.secretDeclarations ?? []
    const updated = await updateProject(project.id, {
      config: {
        ...latestConfig,
        secretDeclarations: existing.filter((d) => d.name !== name)
      }
    })
    if (updated === false) {
      return removeFailed()
    }
    const results = await Promise.allSettled(
      reached.map((target) => deleteProjectSecretBinding(project.id, name, target.id))
    )
    const failedHosts: string[] = []
    for (let i = 0; i < results.length; i++) {
      const result = results[i]
      if (result?.status === 'rejected' && !isProjectSecretsMethodUnsupportedError(result.reason)) {
        failedHosts.push(reached[i]?.label ?? reached[i]?.id ?? 'unknown')
      }
    }
    failedHosts.push(...offline.map(({ label }) => label))
    if (failedHosts.length > 0) {
      toast.warning(
        t(
          'settings.project.secrets.removePartialHosts',
          'Removed {{name}}, but could not clear stored values on: {{hosts}}',
          { name, hosts: failedHosts.join(', ') }
        )
      )
    }
    return true
  } catch (error) {
    toast.error(errorMessage(error))
    return false
  }
}
