import { FileText, Globe, Link2, Loader2, LogIn, Terminal, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'

function FileToLinkArt(): React.JSX.Element {
  return (
    <div
      aria-hidden
      className="flex items-center justify-center border-b border-border/60 bg-gradient-to-b from-muted/70 to-transparent py-6"
    >
      <span className="flex size-10 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground shadow-xs">
        <FileText className="size-4.5" />
      </span>
      <span className="w-7 border-t border-dashed border-muted-foreground/50" />
      <span className="flex size-12 items-center justify-center rounded-xl bg-primary text-primary-foreground">
        <Link2 className="size-5" />
      </span>
      <span className="w-7 border-t border-dashed border-muted-foreground/50" />
      <span className="flex size-10 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground shadow-xs">
        <Globe className="size-4.5" />
      </span>
    </div>
  )
}

function SetupStep({ icon: Icon, text }: { icon: LucideIcon; text: string }): React.JSX.Element {
  return (
    <li className="flex gap-2.5 text-xs leading-5">
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <span>{text}</span>
    </li>
  )
}

/** One button for everything still between this file and its link, with each extra step spelled out above it. */
export function ArtifactSharePrompt({
  notice,
  signedIn,
  signInUnavailable,
  turnsOnSharing,
  sharing,
  disabled,
  onShare
}: {
  notice: string | null
  signedIn: boolean
  /** A web client, or a build without Orca Cloud: no button here could ever get a link. */
  signInUnavailable: boolean
  turnsOnSharing: boolean
  sharing: boolean
  disabled: boolean
  onShare: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const signingIn = useAppStoreKey('orcaProfileSignInProgress', Boolean)

  if (signInUnavailable) {
    return (
      <p className="p-4 text-sm font-medium">
        {t(
          'auto.components.artifacts.artifact-publish-flow.9a078a0c65',
          'Artifact sharing is unavailable'
        )}
      </p>
    )
  }

  const label =
    sharing && signingIn
      ? t('auto.components.OrcaSignInProgress.signingIn', 'Signing in…')
      : notice
        ? t('auto.components.artifacts.ArtifactPublishButton.shareAnyway', 'Share anyway')
        : turnsOnSharing
          ? t(
              'auto.components.artifacts.ArtifactSharePrompt.turnOnAndGet',
              'Turn on sharing and get link'
            )
          : signedIn
            ? t('auto.components.artifacts.ArtifactSharePrompt.getLink', 'Get link')
            : t(
                'auto.components.artifacts.ArtifactSharePrompt.signInAndGet',
                'Sign in and get link'
              )

  return (
    <>
      {notice ? null : <FileToLinkArt />}
      <div className="space-y-4 p-4">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold">
            {notice
              ? t(
                  'auto.components.artifacts.ArtifactSharePrompt.noticeTitle',
                  'Some images won’t be included'
                )
              : t(
                  'auto.components.artifacts.ArtifactSharePrompt.title',
                  'Share this file with a link'
                )}
          </h3>
          <p className="text-xs leading-5 text-muted-foreground">
            {notice ??
              t(
                'auto.components.artifacts.ArtifactSharePrompt.description',
                'Anyone with the link can open it in a browser. No Orca account needed.'
              )}
          </p>
        </div>
        {signedIn && !turnsOnSharing ? null : (
          <ul className="space-y-2">
            {signedIn ? null : (
              <SetupStep
                icon={LogIn}
                text={t(
                  'auto.components.artifacts.ArtifactSharePrompt.signInStep',
                  'Sign in with your browser. Keep this open to get your link.'
                )}
              />
            )}
            {turnsOnSharing ? (
              <SetupStep
                icon={Terminal}
                text={t(
                  'auto.components.artifacts.ArtifactSharePrompt.turnOnStep',
                  'Turns on sharing for this device. Agents and the orca CLI can publish public links too. Links stay public until deleted in Artifacts.'
                )}
              />
            ) : null}
          </ul>
        )}
        <Button
          type="button"
          className="h-auto min-h-9 w-full whitespace-normal"
          disabled={disabled || sharing}
          onClick={onShare}
        >
          {sharing ? <Loader2 className="animate-spin" /> : null}
          {label}
        </Button>
      </div>
    </>
  )
}
