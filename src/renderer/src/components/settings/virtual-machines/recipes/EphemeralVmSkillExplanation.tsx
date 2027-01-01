import { ArrowRight, Bot, Check, Copy, Loader2 } from 'lucide-react'
import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import {
  launchEnvironmentSetupAgent,
  pickEnvironmentSetupRepo
} from '@/lib/agent-session/launch/environment-setup-agent-launch'
import { isSupersededClipboardWriteError } from '@/lib/clipboard/clipboard-write-failure'
import { useAppStore } from '@/store/index'
import { useUserManagedRepos } from '@/store/repos/user-managed-repos'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Button } from '@/components/ui/button'

// Keep the nudge short; the skill owns provider choice, setup, authentication and validation.
const AGENT_PROMPT =
  'Use the orca-per-workspace-env skill to set up a per-workspace environment for this repo.'

export function EphemeralVmSkillExplanation(): React.JSX.Element {
  const t = useTranslate()
  const repos = useUserManagedRepos()
  const activeRepoId = useAppStoreKey('activeRepoId')
  const setupRepo = pickEnvironmentSetupRepo(repos, activeRepoId)
  const [agentLaunching, setAgentLaunching] = useState(false)
  const [promptCopied, setPromptCopied] = useState(false)
  const mountedRef = useMountedRef()
  const promptResetTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (promptResetTimerRef.current !== null) {
        window.clearTimeout(promptResetTimerRef.current)
      }
    }
  }, [])

  const copyPrompt = async (): Promise<void> => {
    try {
      await window.api.ui.writeClipboardText(AGENT_PROMPT)
      useAppStore.getState().recordFeatureInteraction('ephemeral-vm-setup')
      if (!mountedRef.current) {
        return
      }
      setPromptCopied(true)
      if (promptResetTimerRef.current !== null) {
        window.clearTimeout(promptResetTimerRef.current)
      }
      promptResetTimerRef.current = window.setTimeout(() => {
        promptResetTimerRef.current = null
        setPromptCopied(false)
      }, 1500)
    } catch (error) {
      if (!isSupersededClipboardWriteError(error)) {
        toast.error(
          t('auto.components.settings.EphemeralVmsPane.copyError', 'Could not copy the prompt.')
        )
      }
    }
  }

  const setUpWithAgent = (): void => {
    if (!setupRepo) {
      return
    }
    setAgentLaunching(true)
    void launchEnvironmentSetupAgent({ repoId: setupRepo.id })
      .then((launched) => {
        if (launched) {
          useAppStore.getState().recordFeatureInteraction('ephemeral-vm-setup')
        }
      })
      .catch(() => undefined)
      .then(() => {
        if (mountedRef.current) {
          setAgentLaunching(false)
        }
      })
  }

  return (
    <div className="space-y-3 rounded-lg border border-border/60 bg-card/30 p-4">
      <div className="text-sm font-medium">
        {t('auto.components.settings.EphemeralVmsPane.whatTitle', 'What the skill does, with you')}
      </div>
      <ul className="space-y-2">
        <WhatItem
          text={t(
            'auto.components.settings.EphemeralVmsPane.whatScaffold',
            'Writes the recipe & scripts for your provider — connected over an Orca server or SSH.'
          )}
        />
        <WhatItem
          text={t(
            'auto.components.settings.EphemeralVmsPane.whatBuild',
            'Builds a reusable base image and signs your agent in.'
          )}
        />
        <WhatItem
          text={t(
            'auto.components.settings.EphemeralVmsPane.whatValidate',
            'Validates it so you can create a workspace on it.'
          )}
        />
      </ul>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pt-1">
        <Button
          type="button"
          size="sm"
          disabled={!setupRepo || agentLaunching}
          onClick={setUpWithAgent}
        >
          {agentLaunching ? <Loader2 className="animate-spin" /> : <Bot />}
          {t('auto.components.settings.EphemeralVmsPane.setUpWithAgent', 'Set up with agent')}
        </Button>
        <span className="min-w-0 flex-1 text-xs text-muted-foreground">
          {setupRepo
            ? t(
                'auto.components.settings.EphemeralVmsPane.setUpWithAgentHint',
                'Starts your default agent in {{repo}}. It edits orca.yaml, runs the doctors until they pass, and opens a PR.',
                { repo: setupRepo.displayName }
              )
            : t(
                'auto.components.settings.EphemeralVmsPane.setUpWithAgentNoRepo',
                'Add a project first.'
              )}
        </span>
      </div>
      <div className="space-y-2 pt-1">
        <div className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.EphemeralVmsPane.promptHint',
            'In any workspace, ask your agent:'
          )}
        </div>
        <div className="flex items-center gap-2 rounded-md border border-border/60 bg-background/50 px-3 py-2">
          <code className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
            {AGENT_PROMPT}
          </code>
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="shrink-0 gap-1.5"
            aria-label={t('auto.components.settings.EphemeralVmsPane.copy', 'Copy')}
            onClick={() => void copyPrompt()}
          >
            {promptCopied ? (
              <>
                <Check className="size-3" />
                {t('auto.components.settings.EphemeralVmsPane.copied', 'Copied')}
              </>
            ) : (
              <Copy className="size-3" />
            )}
          </Button>
        </div>
      </div>
    </div>
  )
}

function WhatItem({ text }: { text: string }): React.JSX.Element {
  return (
    <li className="flex items-start gap-2.5 text-sm text-muted-foreground">
      <ArrowRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <span>{text}</span>
    </li>
  )
}
