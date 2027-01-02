import type { ReactNode } from 'react'
import { toast } from 'sonner'
import { errorMessage } from '#shared/errors/error-message'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { ProjectUpdateArgs } from '#shared/project/project-types'
import { getIntlLocaleForCopy } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { ConfirmationDialogContextValue } from '@/lib/confirmation/confirmation-dialog-context'
import {
  deleteProjectSecretBinding,
  isProjectSecretsMethodUnsupportedError
} from '@/lib/project-secrets/project-secret-host-client'
import { HostNamesInText, hostNameSlot } from '../../host-scope/HostNamesInText'
import {
  isProjectSecretHostOffline,
  nameProjectSecretComputers,
  type ProjectSecretComputer
} from './project-secret-hosts'
import type { ProjectSecretsState } from './use-project-secrets-state'

/** Names up to three computers; from four, the first two and a number. */
function listComputers(t: Translate, computers: readonly ProjectSecretComputer[]): string {
  const shown = computers.length > 3 ? computers.slice(0, 2) : computers
  const items = shown.map(({ id }, index) =>
    id === LOCAL_EXECUTION_HOST_ID
      ? t('settings.project.secrets.removeHere', 'this computer')
      : hostNameSlot(index)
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

function computersLine(text: string, computers: readonly ProjectSecretComputer[]): ReactNode {
  return (
    <span className="block">
      <HostNamesInText text={text} names={computers.map(({ label }) => label)} />
    </span>
  )
}

/** Asks, then removes the secret and its values on the computers the question named. */
export async function removeProjectSecret({
  t,
  confirm,
  name,
  state,
  updateProject
}: {
  t: Translate
  confirm: ConfirmationDialogContextValue
  name: string
  state: Pick<ProjectSecretsState, 'activeHostId' | 'readRemoval' | 'noteRemoved'>
  updateProject: (projectId: string, updates: ProjectUpdateArgs['updates']) => unknown
}): Promise<void> {
  const removeFailed = (): void => {
    toast.error(
      t('settings.project.secrets.removeFailed', 'Could not remove secret {{name}}. Try again.', {
        name
      })
    )
  }
  const asked = state.readRemoval(name)
  const computers = nameProjectSecretComputers(asked?.hostIds ?? [], t)
  const offline = computers.filter(({ id }) => isProjectSecretHostOffline(id))
  const reached = computers.filter((computer) => !offline.includes(computer))
  // The picked computer saves the list first, so nothing can be removed without it.
  if (!reached.some(({ id }) => id === state.activeHostId)) {
    return removeFailed()
  }
  const confirmed = await confirm({
    title: t('settings.project.secrets.removeTitle', 'Remove {{name}}?', { name }),
    description: (
      <>
        {computersLine(
          t(
            'settings.project.secrets.removeDeletes',
            'Any saved value is deleted on {{computers}}',
            { computers: listComputers(t, reached) }
          ),
          reached
        )}
        {offline.length > 0 &&
          computersLine(
            t('settings.project.secrets.removeOffline', 'Offline: {{computers}}', {
              computers: listComputers(t, offline)
            }),
            offline
          )}
      </>
    ),
    confirmLabel: t('common.remove', 'Remove'),
    confirmVariant: 'destructive',
    ignoresOpeningGesture: 'buttons'
  })
  if (!confirmed) {
    return
  }
  const current = state.readRemoval(name)
  if (
    !current ||
    current.key !== asked?.key ||
    computers.some((c) => isProjectSecretHostOffline(c.id) !== offline.includes(c))
  ) {
    return removeFailed()
  }
  const { project } = current
  try {
    const secretDeclarations = (project.config?.secretDeclarations ?? []).filter(
      (declaration) => declaration.name !== name
    )
    const updated = await updateProject(project.id, {
      config: { ...project.config, secretDeclarations }
    })
    if (updated === false) {
      return removeFailed()
    }
    const results = await Promise.allSettled(
      reached.map(({ id }) => deleteProjectSecretBinding(project.id, name, id))
    )
    const failed = reached.filter((_, index) => {
      const result = results[index]
      return result?.status === 'rejected' && !isProjectSecretsMethodUnsupportedError(result.reason)
    })
    const kept = [...failed, ...offline]
    if (kept.length > 0) {
      toast.warning(
        t(
          'settings.project.secrets.removePartialHosts',
          'Removed {{name}}, but could not clear stored values on: {{hosts}}',
          { name, hosts: kept.map(({ label }) => label).join(', ') }
        )
      )
    }
    state.noteRemoved(name)
  } catch (error) {
    toast.error(errorMessage(error))
  }
}
