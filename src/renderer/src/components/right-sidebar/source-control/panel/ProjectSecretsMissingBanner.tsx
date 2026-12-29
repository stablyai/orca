import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, KeyRound } from 'lucide-react'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  checkProjectSecretsReadiness,
  isProjectSecretsMethodUnsupportedError
} from '@/lib/project-secrets/project-secret-host-client'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { appStoreActions } from '@/store/actions'

type ProjectSecretsMissingBannerProps = {
  repoId: string
  projectId?: string
  hostId?: ExecutionHostId
}

export function ProjectSecretsMissingBanner({
  repoId,
  projectId,
  hostId
}: ProjectSecretsMissingBannerProps): React.JSX.Element | null {
  const t = useTranslate()
  const projects = useAppStoreKey('projects')
  const projectHostSetups = useAppStoreKey('projectHostSetups')
  const openSettingsTarget = appStoreActions.openSettingsTarget

  const project = useMemo(() => {
    if (projectId) {
      return projects.find((entry) => entry.id === projectId) ?? null
    }
    const setup = projectHostSetups.find((entry) => entry.repoId === repoId)
    return setup ? (projects.find((entry) => entry.id === setup.projectId) ?? null) : null
  }, [projects, projectHostSetups, projectId, repoId])

  const requiredDeclarations = useMemo(
    () => (project?.config?.secretDeclarations ?? []).filter((d) => d.required !== false),
    [project?.config?.secretDeclarations]
  )

  const [unboundNames, setUnboundNames] = useState<string[]>([])
  const [failedNames, setFailedNames] = useState<string[]>([])
  const [checkFailed, setCheckFailed] = useState(false)

  useEffect(() => {
    if (!project || requiredDeclarations.length === 0) {
      setUnboundNames([])
      setFailedNames([])
      setCheckFailed(false)
      return
    }
    let cancelled = false
    void checkProjectSecretsReadiness(
      {
        projectId: project.id,
        declarations: requiredDeclarations
      },
      hostId
    )
      .then((res) => {
        if (cancelled) {
          return
        }
        setCheckFailed(false)
        setUnboundNames(
          res.entries
            .filter((entry) => entry.required && entry.status === 'missing-binding')
            .map((entry) => entry.name)
        )
        setFailedNames(
          res.entries
            .filter(
              (entry) =>
                entry.required && entry.status !== 'resolved' && entry.status !== 'missing-binding'
            )
            .map((entry) => entry.name)
        )
      })
      .catch((error) => {
        if (!cancelled) {
          setUnboundNames([])
          setFailedNames([])
          setCheckFailed(!isProjectSecretsMethodUnsupportedError(error))
        }
      })
    return () => {
      cancelled = true
    }
  }, [project, requiredDeclarations, hostId])

  const affectedNames = [...unboundNames, ...failedNames]
  const visible = Boolean(project && (checkFailed || affectedNames.length > 0))

  const titleText = checkFailed
    ? t(
        'sourceControl.projectSecrets.checkFailedTitle',
        'Could not check required secrets on this host'
      )
    : unboundNames.length > 0 && failedNames.length === 0
      ? t('sourceControl.projectSecrets.missingTitle', '{{count}} required secrets unbound', {
          count: unboundNames.length,
          defaultValue_one: '{{count}} required secret unbound'
        })
      : failedNames.length > 0 && unboundNames.length === 0
        ? t(
            'sourceControl.projectSecrets.failedTitle',
            '{{count}} required secrets failed to resolve',
            {
              count: failedNames.length,
              defaultValue_one: '{{count}} required secret failed to resolve'
            }
          )
        : t(
            'sourceControl.projectSecrets.attentionTitle',
            '{{count}} required secrets need attention',
            {
              count: affectedNames.length,
              defaultValue_one: '{{count}} required secret needs attention'
            }
          )

  return (
    <Collapse open={visible} className="shrink-0">
      <div className="px-2 pt-2">
        <div
          role="status"
          className="flex items-start justify-between gap-2 rounded-md border border-annotation-highlight/35 bg-annotation-highlight/10 px-2.5 py-2"
        >
          <div className="flex min-w-0 items-start gap-2">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-annotation-highlight" />
            <div className="min-w-0">
              <p className="text-xs font-medium text-foreground">{titleText}</p>
              {affectedNames.length > 0 ? (
                <p className="truncate font-mono text-2xs text-muted-foreground">
                  {affectedNames.join(', ')}
                </p>
              ) : null}
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => {
              openSettingsTarget({ pane: 'repo', repoId, sectionId: 'project-secrets' })
              useAppStore.getState().openSettingsPage()
            }}
          >
            <KeyRound className="size-3" />
            {t('sourceControl.projectSecrets.configure', 'Configure')}
          </Button>
        </div>
      </div>
    </Collapse>
  )
}
