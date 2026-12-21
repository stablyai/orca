// @protected-copy scope=file
import { useState } from 'react'
import { toast } from 'sonner'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { PluginListEntry } from '../list/plugin-list-entries'
import { pluginUpdateAction, type CheckedGitUpdate } from './plugin-git-updates'

export function usePluginGitUpdates(openCatalog: (entries: PluginListEntry[]) => void) {
  const t = useTranslate()
  const [updates, setUpdates] = useState(new Map<string, CheckedGitUpdate>())
  const [busy, setBusy] = useState(new Set<string>())
  const { checkGitUpdate, requestGitUpdate } = window.api.plugins

  const run = async (entry: PluginListEntry, intent: 'check' | 'update'): Promise<void> => {
    const action = pluginUpdateAction(entry, intent)
    if (action?.kind === 'catalog') {
      openCatalog([entry])
      return
    }
    if (!action || busy.has(entry.pluginKey)) {
      return
    }
    const { pluginKey } = action
    setBusy((keys) => new Set(keys).add(pluginKey))
    const next = await runGitUpdate(action, entry.name, updates.get(pluginKey), t)
    setUpdates((previous) => {
      const updated = new Map(previous)
      if (next) {
        updated.set(pluginKey, next)
      } else {
        updated.delete(pluginKey)
      }
      return updated
    })
    setBusy((keys) => {
      const remaining = new Set(keys)
      remaining.delete(pluginKey)
      return remaining
    })
  }

  return {
    updates: !isWebClientLocation() && checkGitUpdate && requestGitUpdate ? updates : null,
    busy,
    run
  }
}

type GitAction = Exclude<ReturnType<typeof pluginUpdateAction>, null | { kind: 'catalog' }>

async function runGitUpdate(
  action: GitAction,
  name: string,
  previous: CheckedGitUpdate | undefined,
  t: Translate
): Promise<CheckedGitUpdate | undefined> {
  const { checkGitUpdate, requestGitUpdate } = window.api.plugins
  if (!checkGitUpdate || !requestGitUpdate) {
    return undefined
  }
  const { pluginKey } = action
  try {
    const result =
      action.kind === 'check'
        ? await checkGitUpdate({ pluginKey })
        : await requestGitUpdate({ pluginKey, candidateId: action.candidateId })
    switch (result.status) {
      case 'available':
        if (action.kind === 'check') {
          return { source: action.source, candidate: result }
        }
        break
      case 'up-to-date':
        toast.info(t('plugins.gitUpdate.current', '{{name}} is up to date.', { name }))
        break
      case 'updated':
        if (result.needsReview) {
          toast.info(
            t(
              'plugins.gitUpdateReview.installedNeedsReview',
              'Update installed. Review the plugin in Settings → Plugins.'
            )
          )
        }
        break
      case 'review-required':
        break
      case 'busy':
        toast.info(t('plugins.gitUpdateReview.busy', 'The plugin is busy. Try again.'))
        return previous
      case 'changed':
        toast.info(
          t(
            'plugins.gitUpdateReview.changed',
            'The plugin or update changed. Check for updates again.'
          )
        )
        break
      case 'pinned':
      case 'unsupported':
      case 'source-mismatch':
      case 'check-failed':
        toast.error(
          t('plugins.gitUpdate.checkFailed', 'Couldn’t check for updates to {{name}}.', {
            name
          })
        )
    }
  } catch {
    toast.error(
      action.kind === 'check'
        ? t('plugins.gitUpdate.checkFailed', 'Couldn’t check for updates to {{name}}.', {
            name
          })
        : t(
            'plugins.gitUpdate.updateFailed',
            'Couldn’t update {{name}}. Check for updates again.',
            { name }
          )
    )
  }
  return undefined
}
