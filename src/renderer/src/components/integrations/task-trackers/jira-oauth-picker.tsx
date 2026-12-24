import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { taskProviderErrorText } from '@/lib/work-items/task-provider-error-copy'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import type { JiraOAuthSitePicker } from '../../../../../shared/jira/jira-types'

// Module-level so the hook has no try/finally, which React Compiler can't compile.
async function settle<T>(
  run: () => Promise<T>
): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  try {
    return { ok: true, value: await run() }
  } catch (error) {
    return { ok: false, error }
  }
}

export function useJiraOAuthPicker(open: boolean, onConnected: () => void) {
  const mounted = useMountedRef()
  const operation = useRef<{ cancelled: boolean } | null>(null)
  useEffect(
    () => () => {
      if (operation.current) {
        operation.current.cancelled = true
        operation.current = null
        void window.api.jira.oauthCancel?.().catch(() => {})
      }
    },
    [open]
  )
  const t = useTranslate()
  const [picker, setPicker] = useState<JiraOAuthSitePicker | null>(null)
  const [chosen, setChosen] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [previousOpen, setPreviousOpen] = useState(open)
  if (previousOpen !== open) {
    setPreviousOpen(open)
    if (open) {
      setBusy(false)
      setPicker(null)
      setChosen([])
      setError(null)
    }
  }

  function fail(failure: unknown): void {
    setError(
      failure instanceof Error
        ? taskProviderErrorText(failure.message)
        : t('jira.oauth.failed', 'Jira sign-in failed.')
    )
    setPicker(null)
  }

  async function submit(): Promise<void> {
    const { oauthStart, oauthFinish } = window.api.jira
    if (!oauthStart || !oauthFinish || busy) {
      return
    }
    const active = { cancelled: false }
    operation.current = active
    setBusy(true)
    setError(null)
    if (picker) {
      const finished = await settle(() => oauthFinish(picker.ticket, chosen))
      if (finished.ok) {
        void appStoreActions.checkJiraConnection()
      }
      if (mounted.current && !active.cancelled) {
        if (finished.ok) {
          operation.current = null
          onConnected()
        } else {
          fail(finished.error)
        }
        setBusy(false)
      }
      return
    }
    const started = await settle(oauthStart)
    if (mounted.current && !active.cancelled) {
      if (started.ok) {
        setPicker(started.value)
        setChosen([])
      } else {
        fail(started.error)
      }
      setBusy(false)
    }
  }

  return {
    picker,
    chosen,
    busy,
    error,
    submit,
    choose: (id: string, checked: boolean) =>
      setChosen((current) => (checked ? [...current, id] : current.filter((entry) => entry !== id)))
  }
}

export function JiraOAuthPicker({
  flow,
  onUseToken
}: {
  flow: ReturnType<typeof useJiraOAuthPicker>
  onUseToken: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {flow.picker ? (
        <div className="max-h-60 space-y-2 overflow-y-auto scrollbar-sleek">
          {flow.picker.sites.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t('jira.oauth.noSites', 'Atlassian did not return any Jira sites.')}
            </p>
          ) : (
            flow.picker.sites.map((site) => (
              <Label key={site.id} className="items-start">
                <Checkbox
                  checked={flow.chosen.includes(site.id)}
                  disabled={flow.busy}
                  onCheckedChange={(checked) => flow.choose(site.id, checked === true)}
                />
                <span className="min-w-0 space-y-1">
                  <span className="block wrap-anywhere">{site.name}</span>
                  <span className="block wrap-anywhere text-xs text-muted-foreground">
                    {site.url}
                  </span>
                  {site.replacesToken ? (
                    <span className="block text-xs text-muted-foreground">
                      {t('jira.oauth.replaceApiToken', 'Uses OAuth for this site in this profile.')}
                    </span>
                  ) : null}
                </span>
              </Label>
            ))
          )}
        </div>
      ) : null}
      {flow.busy && !flow.picker ? (
        <p className="text-sm text-muted-foreground">
          {t('jira.oauth.waiting', 'Finish signing in in your browser.')}
        </p>
      ) : null}
      {flow.error ? (
        <p role="alert" className="text-xs text-destructive">
          {flow.error}
        </p>
      ) : null}
      <Button
        type="button"
        variant="link"
        size="inline"
        className="self-start"
        disabled={flow.busy}
        onClick={onUseToken}
      >
        {t('jira.oauth.useApiToken', 'Use an API token instead')}
      </Button>
    </>
  )
}
