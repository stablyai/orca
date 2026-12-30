import { Trans } from 'react-i18next'
import { i18n } from '@/i18n/i18n'
import type { RepoCommandKind } from '#shared/workspace-setup/repo-command-kind'
import { useTranslate } from '@/i18n/use-translate'

const ARTIFACT_URL_TEMPLATE_TOKEN = '{{artifact_url}}'

export function RepositoryIssueCommandSetting({
  kind,
  issueCommandDraft,
  setIssueCommandDraft,
  hasSharedIssueCommand,
  issueCommandSaveError,
  issueCommandReadOnly,
  issueCommandStoppedDistro,
  commitIssueCommand
}: {
  kind: RepoCommandKind
  issueCommandDraft: string
  setIssueCommandDraft: (value: string) => void
  hasSharedIssueCommand: boolean
  issueCommandSaveError: string | null
  issueCommandReadOnly: boolean
  issueCommandStoppedDistro: string | null
  commitIssueCommand: () => Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const token = { artifact_url: ARTIFACT_URL_TEMPLATE_TOKEN }
  const copy =
    kind === 'review'
      ? {
          title: t(
            'auto.components.settings.RepositoryHooksSection.reviewCommandTitle',
            'Custom review command'
          ),
          description: t(
            'auto.components.settings.RepositoryHooksSection.reviewCommandPromptOnlyDescription',
            'Optional override. Orca sends this text to the agent as its prompt and never runs it as a command. Use <artifactUrl>{{artifact_url}}</artifactUrl> for the linked pull or merge request URL.',
            token
          ),
          placeholder: t(
            'auto.components.settings.RepositoryHooksSection.reviewCommandPlaceholder',
            'Review {{artifact_url}}',
            token
          )
        }
      : {
          title: t(
            'auto.components.settings.RepositoryHooksSection.da00f141c2',
            'Custom GitHub issue command'
          ),
          description: t(
            'auto.components.settings.RepositoryHooksSection.issueCommandDescription',
            'Optional override. Use <artifactUrl>{{artifact_url}}</artifactUrl> for the linked issue or PR URL.',
            token
          ),
          placeholder: t(
            'auto.components.settings.RepositoryHooksSection.4084720f47',
            'Complete {{artifact_url}}',
            token
          )
        }
  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <h5 className="text-sm font-semibold">{copy.title}</h5>
        <p className="text-xs text-muted-foreground">
          <Trans
            i18n={i18n}
            defaults={copy.description}
            values={token}
            components={{ artifactUrl: <code className="rounded bg-muted px-1 py-0.5" /> }}
          />
        </p>
      </div>
      <textarea
        value={issueCommandDraft}
        aria-label={copy.title}
        readOnly={issueCommandReadOnly}
        onChange={(event) => setIssueCommandDraft(event.target.value)}
        onBlur={() => void commitIssueCommand()}
        placeholder={copy.placeholder}
        rows={4}
        spellCheck={false}
        className="w-full min-w-0 resize-y rounded-md border border-input bg-muted/20 px-3 py-2 font-mono text-xs shadow-xs transition-[color,box-shadow] outline-none placeholder:italic placeholder:text-muted-foreground focus-visible:border-ring focus-visible:bg-background focus-visible:ring-[3px] focus-visible:ring-ring/40"
      />
      <p className="text-[11px] text-muted-foreground">
        <Trans
          i18n={i18n}
          defaults={
            hasSharedIssueCommand
              ? t(
                  'auto.components.settings.RepositoryHooksSection.issueCommandSharedDefault',
                  'Leave blank to use the repo default from <yaml>orca.yaml</yaml>.'
                )
              : t(
                  'auto.components.settings.RepositoryHooksSection.issueCommandOptionalDefault',
                  'Leave blank to use the repo default from <yaml>orca.yaml</yaml> when one exists.'
                )
          }
          components={{ yaml: <code className="rounded bg-muted px-1 py-0.5" /> }}
        />
      </p>
      {issueCommandStoppedDistro ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.RepositoryHooksSection.issueCommandWslStopped',
            'WSL distro {{distro}} is stopped. Open a terminal in it to see or edit this command.',
            { distro: issueCommandStoppedDistro }
          )}
        </p>
      ) : null}
      {kind === 'review' && issueCommandReadOnly && !issueCommandStoppedDistro ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.RepositoryHooksSection.reviewCommandUnavailable',
            "This project's review command can't be read from here, so it can't be edited."
          )}
        </p>
      ) : null}
      {issueCommandSaveError ? (
        <p className="text-xs text-destructive">{issueCommandSaveError}</p>
      ) : null}
    </div>
  )
}
