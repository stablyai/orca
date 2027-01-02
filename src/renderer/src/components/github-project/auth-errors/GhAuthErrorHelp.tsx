/** Diagnose gh auth failures because environment tokens override keyring credentials and make auth refresh ineffective. */
import { useEffect, useState } from 'react'
import { ExternalLink, RotateCw } from 'lucide-react'
import { toast } from 'sonner'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { Button } from '@/components/ui/button'
import type { GitHubProjectViewError } from '#shared/github/projects/project-result-types'
import type { GhAuthDiagnostic } from '#shared/github/accounts/auth-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  ghAuthLoginCommand,
  ghAuthRefreshCommand
} from '#shared/github/projects/project-gh-auth-commands'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { projectViewErrorMessage } from './project-view-error-copy'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

type AuthErrorKind = 'auth_required' | 'scope_missing'

type GhAuthError = GitHubProjectViewError & { type: AuthErrorKind }

export function isGhAuthError(error: GitHubProjectViewError): error is GhAuthError {
  return error.type === 'auth_required' || error.type === 'scope_missing'
}

// Scope commands to the Enterprise host; signing in to github.com cannot repair GHES credentials.
function enterpriseHost(host: string | null | undefined): string | undefined {
  return host && host.toLowerCase() !== 'github.com' ? host : undefined
}

function loginCommandForHost(host: string | null | undefined): string {
  return ghAuthLoginCommand(enterpriseHost(host))
}

function refreshCommandForHost(host: string | null | undefined): string {
  return ghAuthRefreshCommand(enterpriseHost(host))
}

// Environment cleanup commands differ between PowerShell on Windows and bash/zsh on macOS/Linux.
const IS_WINDOWS = typeof navigator !== 'undefined' && /Win(dows|32|64)/i.test(navigator.userAgent)

function reloadOrcaRenderer(): void {
  void window.api.app.reload().catch((error) => {
    console.error(
      '[github-projects] Renderer reload refused:',
      error instanceof Error ? error.name : typeof error
    )
  })
}

function findEnvVarCommand(
  varName: string,
  t: Translate = translate
): { label: string; command: string } {
  if (IS_WINDOWS) {
    return {
      label: t(
        'auto.components.github.project.GhAuthErrorHelp.df636f5886',
        'Check if it’s set (PowerShell)'
      ),
      command: `Get-ChildItem Env:${varName}`
    }
  }
  return {
    label: t('auto.components.github.project.GhAuthErrorHelp.ae43542893', 'Find where it’s set'),
    command: `grep -RIn '${varName}' ~/.zshrc ~/.zshenv ~/.bashrc ~/.bash_profile ~/.profile ~/.config 2>/dev/null`
  }
}

function unsetEnvVarCommand(
  varName: string,
  t: Translate = translate
): { label: string; command: string } {
  if (IS_WINDOWS) {
    // User-scope changes require a fresh shell and Orca relaunch.
    return {
      label: t(
        'auto.components.github.project.GhAuthErrorHelp.fd17b3019f',
        'Unset (PowerShell, persistent)'
      ),
      command: `Remove-Item Env:${varName}; [Environment]::SetEnvironmentVariable('${varName}', $null, 'User')`
    }
  }
  return {
    label: t('auto.components.github.project.GhAuthErrorHelp.891a7d4616', 'Unset for this shell'),
    command: `unset ${varName}`
  }
}

export function showCopyError(): void {
  toast.error(
    translate('auto.components.github.project.GhAuthErrorHelp.8a7f6bf5dc', 'Failed to copy')
  )
}

type Remediation = {
  summary: string
  detail?: string
  commands: { label: string; command: string }[]
  docsUrl?: string
  /** The one-line form under rows that are still on screen; absent until the cause is known. */
  line?: {
    message: string
    reason: string
    action: { label: string; command: string } | { docsUrl: string }
  }
}

function runThenRetry(t: Translate): string {
  return t('projectViews.authHelp.runThenRetry', 'Run the command in a terminal, then press Retry.')
}

function envTokenLine(varName: string, reason: string, t: Translate): Remediation['line'] {
  return {
    message: t(
      'projectViews.authHelp.envTokenNoAccess',
      "The token in `{{varName}}` doesn't give access to this project.",
      { varName }
    ),
    reason,
    action: findEnvVarCommand(varName, t)
  }
}

export function buildRemediation(
  errorMessage: string,
  kind: AuthErrorKind,
  diag: GhAuthDiagnostic | null,
  requestedHost?: string,
  t: Translate = translate
): Remediation {
  // Keep the original guidance usable while diagnosis loads or is unavailable.
  if (!diag) {
    return {
      summary: errorMessage,
      commands: [
        {
          label: t('auto.components.github.project.GhAuthErrorHelp.b436c586d1', 'Copy command'),
          command:
            kind === 'auth_required'
              ? loginCommandForHost(requestedHost)
              : refreshCommandForHost(requestedHost)
        }
      ]
    }
  }

  // Missing Enterprise credentials outrank token/scope advice for another host.
  if (
    diag.requiredHost &&
    enterpriseHost(diag.requiredHost) &&
    diag.requiredHostAuthenticated === false
  ) {
    const summary = t('projectViews.authHelp.hostSignedOut', '`gh` is not signed in to {{host}}.', {
      host: diag.requiredHost
    })
    const login = {
      label: t('auto.components.github.project.GhAuthErrorHelp.9c2da6353b', 'Copy login command'),
      command: loginCommandForHost(diag.requiredHost)
    }
    return {
      summary,
      detail: t(
        'projectViews.authHelp.hostSignedOutDetail',
        'GitHub Enterprise hosts need their own `gh` login, separate from github.com. Run the login command in a terminal, complete the browser flow on {{host}}, then reload.',
        { host: diag.requiredHost }
      ),
      commands: [login],
      line: { message: summary, reason: runThenRetry(t), action: login }
    }
  }

  if (!diag.ghAvailable) {
    const summary = t(
      'projectViews.authHelp.ghMissing',
      'GitHub CLI (`gh`) is not installed or not on PATH.'
    )
    const detail = t(
      'projectViews.authHelp.ghMissingDetail',
      'Orca uses `gh` to talk to GitHub Projects. Install it from cli.github.com, then sign in.'
    )
    const docsUrl = 'https://cli.github.com/'
    return {
      summary,
      detail,
      commands: [
        {
          label: t(
            'auto.components.github.project.GhAuthErrorHelp.9c2da6353b',
            'Copy login command'
          ),
          command: loginCommandForHost(diag.requiredHost ?? requestedHost)
        }
      ],
      docsUrl,
      line: { message: summary, reason: detail, action: { docsUrl } }
    }
  }

  const active = diag.activeAccount
  // gh auth refresh can exit successfully without changing an environment-supplied token.
  if (active?.envToken) {
    const varName = active.envToken
    const fallback = diag.hasKeyringFallback
      ? t(
          'projectViews.authHelp.envTokenKeyringFallback',
          'Your keyring already has a `gh` login that will take over once the env var is gone.'
        )
      : t(
          'projectViews.authHelp.envTokenLoginAfterUnset',
          'After unsetting it, run `gh auth login` to sign in normally, then retry.'
        )
    const removal = IS_WINDOWS
      ? t(
          'projectViews.authHelp.envTokenRemoveWindows',
          'Find where `{{varName}}` is set (System or User environment variables, or your PowerShell profile), remove it, then restart Orca so the new environment is picked up.',
          { varName }
        )
      : t(
          'projectViews.authHelp.envTokenRemovePosix',
          "Find where `{{varName}}` is exported (commonly `~/.zshrc`, `~/.zshenv`, `~/.bashrc`, `~/.profile`, or your shell's secrets manager), remove it, then restart Orca so the new environment is picked up.",
          { varName }
        )
    const detail = `${removal} ${fallback}`
    return {
      summary: t(
        'projectViews.authHelp.envTokenActive',
        "`{{varName}}` is set in your environment, so `gh` is using that token instead of your keyring login. `gh auth refresh` cannot modify env-supplied tokens — that's why running it didn't help.",
        { varName }
      ),
      detail,
      commands: [findEnvVarCommand(varName, t), unsetEnvVarCommand(varName, t)],
      docsUrl: 'https://cli.github.com/manual/gh_help_environment',
      line: envTokenLine(varName, detail, t)
    }
  }

  // Orca’s inherited token can still shadow credentials refreshed in a separate terminal.
  if (diag.envTokenInProcess && (!active || diag.missingScopes.length > 0)) {
    const varName = diag.envTokenInProcess
    const detail = IS_WINDOWS
      ? t(
          'projectViews.authHelp.envTokenInheritedDetailWindows',
          'Unset `{{varName}}` in the shell that launches Orca (or in your user environment variables), then restart Orca.',
          { varName }
        )
      : t(
          'projectViews.authHelp.envTokenInheritedDetailPosix',
          'Unset `{{varName}}` in the shell that launches Orca (or in your shell rc file), then restart Orca.',
          { varName }
        )
    return {
      summary: t(
        'projectViews.authHelp.envTokenInherited',
        "Orca inherited `{{varName}}` from your shell, and `gh` is using that token. `gh auth refresh` doesn't apply to env-supplied tokens.",
        { varName }
      ),
      detail,
      commands: [findEnvVarCommand(varName, t), unsetEnvVarCommand(varName, t)],
      docsUrl: 'https://cli.github.com/manual/gh_help_environment',
      line: envTokenLine(varName, detail, t)
    }
  }

  if (kind === 'auth_required' || !active) {
    const summary = t('projectViews.authHelp.signedOut', 'You’re not signed in to GitHub via `gh`.')
    const login = {
      label: t('auto.components.github.project.GhAuthErrorHelp.9c2da6353b', 'Copy login command'),
      command: loginCommandForHost(diag.requiredHost)
    }
    return {
      summary,
      commands: [login],
      line: { message: summary, reason: runThenRetry(t), action: login }
    }
  }

  if (diag.missingScopes.length > 0) {
    const summary = t(
      'projectViews.authHelp.missingScopes',
      'Your `gh` token is missing scopes needed for GitHub Projects: {{scopes}}.',
      { scopes: diag.missingScopes.map((scope) => `\`${scope}\``).join(', ') }
    )
    const refresh = {
      label: t('auto.components.github.project.GhAuthErrorHelp.3fefeebde4', 'Copy refresh command'),
      command: refreshCommandForHost(diag.requiredHost)
    }
    return {
      summary,
      detail: t(
        'projectViews.authHelp.missingScopesDetail',
        'Run the refresh command in a terminal. It will open a browser to authorize the new scopes, then come back here and reload.'
      ),
      commands: [refresh],
      line: {
        message: t(
          'projectViews.authHelp.missingPermission',
          'Your GitHub login is missing a permission for Projects.'
        ),
        reason: `${summary} ${runThenRetry(t)}`,
        action: refresh
      }
    }
  }

  // Valid scopes can still fail on org visibility or SAML SSO authorization.
  const detail = t(
    'projectViews.authHelp.accessDeniedDetail',
    'Your token has the required scopes but GitHub still denied access. If the project is in an org with SAML SSO, you must authorize this token for the org under Settings → Developer settings → Personal access tokens → Configure SSO.'
  )
  const docsUrl =
    'https://docs.github.com/en/enterprise-cloud@latest/authentication/authenticating-with-saml-single-sign-on/authorizing-a-personal-access-token-for-use-with-saml-single-sign-on'
  return {
    summary: errorMessage,
    detail,
    commands: [
      {
        label: t(
          'auto.components.github.project.GhAuthErrorHelp.3fefeebde4',
          'Copy refresh command'
        ),
        command: refreshCommandForHost(diag.requiredHost ?? requestedHost)
      }
    ],
    docsUrl,
    line: {
      message: t('projectViews.authHelp.accessDenied', 'GitHub denied access to this project.'),
      reason: detail,
      action: { docsUrl }
    }
  }
}

/** Diagnoses again for each new failure, keeping the last answer meanwhile so the help does not flicker. */
export function useGhAuthDiagnostic(
  error: GhAuthError | null,
  host: string | undefined,
  sourceTarget: RuntimeClientTarget
): GhAuthDiagnostic | null {
  // This computer's `gh` says nothing about the server that did the read.
  const readHere = sourceTarget.kind === 'local'
  const [diag, setDiag] = useState<GhAuthDiagnostic | null>(null)
  useEffect(() => {
    if (!error || !readHere) {
      setDiag(null)
      return
    }
    let cancelled = false
    const settle = (next: GhAuthDiagnostic | null): void => {
      if (!cancelled) {
        setDiag(next)
      }
    }
    // Diagnostic is best-effort; never block the error UI on it.
    window.api.gh.diagnoseAuth(host ? { host } : undefined).then(
      // The web client answers with an "unavailable" result instead of a diagnosis.
      (next) => settle('ghAvailable' in next ? next : null),
      () => settle(null)
    )
    return () => {
      cancelled = true
    }
  }, [host, error, readHere])
  return diag
}

export function GhAuthErrorHelp({
  error,
  variant = 'block',
  host,
  sourceTarget
}: {
  error: GhAuthError
  variant?: 'block' | 'banner'
  /** GHES host the failing surface talks to; scopes the diagnosis per host. */
  host?: string
  /** Where the failed read ran. */
  sourceTarget: RuntimeClientTarget
}): React.JSX.Element {
  const t = useTranslate()
  const diag = useGhAuthDiagnostic(error, host, sourceTarget)

  const remedy = buildRemediation(
    projectViewErrorMessage(error, { host }, t),
    error.type,
    diag,
    host,
    t
  )
  const docsUrl = remedy.docsUrl

  if (variant === 'banner') {
    return (
      <div className="border-b border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
        <div className="font-medium wrap-anywhere">{remedy.summary}</div>
        {remedy.detail ? (
          <div className="mt-0.5 opacity-80 wrap-anywhere">{remedy.detail}</div>
        ) : null}
        <div className="mt-1 flex flex-wrap gap-1">
          {remedy.commands.map((c) => (
            <CopyTextButton
              key={c.command}
              text={c.command}
              title={c.command}
              label={c.label}
              showLabel
              size="xs"
              variant="outline"
              onCopyError={showCopyError}
            />
          ))}
          {docsUrl ? (
            <button
              type="button"
              onClick={(event) => openAppHttpLink(docsUrl, { event })}
              className="inline-flex items-center gap-1 rounded border border-amber-500/30 px-1.5 py-0.5 text-[11px] hover:bg-amber-500/20"
            >
              <ExternalLink className="size-3" />{' '}
              {t('auto.components.github.project.GhAuthErrorHelp.baa006f9af', 'Docs')}
            </button>
          ) : null}
          {/* Reload diagnostics after refreshing credentials in a terminal. */}
          <button
            type="button"
            onClick={reloadOrcaRenderer}
            className="inline-flex items-center gap-1 rounded border border-amber-500/30 px-1.5 py-0.5 text-[11px] hover:bg-amber-500/20"
          >
            <RotateCw className="size-3" />{' '}
            {t('auto.components.github.project.GhAuthErrorHelp.7e800068d8', 'Reload')}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-2 text-sm">
      <div className="text-foreground wrap-anywhere">{remedy.summary}</div>
      {remedy.detail ? (
        <div className="text-muted-foreground wrap-anywhere">{remedy.detail}</div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {remedy.commands.map((c) => (
          <CopyTextButton
            key={c.command}
            text={c.command}
            title={c.command}
            label={c.label}
            showLabel
            size="sm"
            variant="outline"
            onCopyError={showCopyError}
          />
        ))}
        {docsUrl ? (
          <Button
            size="sm"
            variant="outline"
            onClick={(event) => openAppHttpLink(docsUrl, { event })}
          >
            <ExternalLink className="mr-1 size-3.5" />{' '}
            {t('auto.components.github.project.GhAuthErrorHelp.baa006f9af', 'Docs')}
          </Button>
        ) : null}
        {/* Reload diagnostics after refreshing credentials in a terminal. */}
        <Button size="sm" variant="outline" onClick={reloadOrcaRenderer}>
          <RotateCw className="mr-1 size-3.5" />{' '}
          {t('auto.components.github.project.GhAuthErrorHelp.7e800068d8', 'Reload')}
        </Button>
      </div>
    </div>
  )
}
