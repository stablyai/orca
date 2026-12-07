import { AlertTriangle, CheckCircle2, ShieldCheck } from 'lucide-react'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'

type AgentSecretShieldInfoDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  hiddenPathsCount: number
  backend: string
}

export function AgentSecretShieldInfoDialog({
  open,
  onOpenChange,
  hiddenPathsCount,
  backend
}: AgentSecretShieldInfoDialogProps): React.JSX.Element {
  const t = useTranslate()

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent surface="security" className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheck className="size-4 text-status-success" />
            {t('settings.secretsVault.shieldModalTitle', 'How Agent Secret Shield works')}
          </DialogTitle>
        </DialogHeader>

        <div className="scrollbar-sleek max-h-[75vh] space-y-4 overflow-y-auto pr-1 text-xs">
          <div className="space-y-1.5">
            <div className="font-medium text-foreground">
              {t('settings.secretsVault.shieldMode1Title', 'Mode 1: Soft + Scrub (Harness guard)')}
            </div>
            <p className="text-muted-foreground">
              {t(
                'settings.secretsVault.shieldMode1Body',
                'Keeps normal .env files in your repos so NestJS, TypeORM, Jest, and dev servers work with zero changes. Orca blocks direct AI tool reads/greps/cat on matched patterns and registers secret values in memory to scrub accidental leaks from output.'
              )}
            </p>
          </div>

          <div className="space-y-1.5">
            <div className="font-medium text-foreground">
              {t(
                'settings.secretsVault.shieldWhenOnTitle',
                'Mode 2: Hard OS surgical ({{backend}})',
                {
                  backend
                }
              )}
            </div>
            <p className="text-muted-foreground">
              {t(
                'settings.secretsVault.shieldWhenOnBody',
                'Hides only Hard file rules (e.g. .env.prod*, *secret*, *.pem, *.key) and the {{count}} $HOME credential path(s) you leave checked. PID isolation is off by default so ps, lsof, and local dev-service monitors keep working.',
                { count: hiddenPathsCount }
              )}
            </p>
          </div>

          <div className="space-y-1.5 rounded-md border border-border/60 bg-muted/20 p-3">
            <div className="flex items-center gap-1.5 font-medium text-foreground">
              <AlertTriangle className="size-3.5 text-amber-500" />
              {t('settings.secretsVault.shieldTradeoffsTitle', 'Trade-offs while enabled')}
            </div>
            <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
              <li>
                {t(
                  'settings.secretsVault.tradeoffSudo',
                  'sudo and setuid binaries cannot run inside Bubblewrap (kernel no_new_privs).'
                )}
              </li>
              <li>
                {t(
                  'settings.secretsVault.tradeoffSsh',
                  'git operations over SSH (~/.ssh) and GPG commit signing (~/.gnupg) are blocked inside agent shells (HTTPS and vaulted gh CLI still work).'
                )}
              </li>
              <li>
                {t(
                  'settings.secretsVault.tradeoffNpmrc',
                  'Private npm registries authenticated via ~/.npmrc will not authenticate inside agents (public packages work normally).'
                )}
              </li>
              <li>
                {t(
                  'settings.secretsVault.tradeoffPid',
                  'Isolated PID namespace hides external host processes from ps/kill, and tools that spawn nested sandboxes may conflict.'
                )}
              </li>
            </ul>
          </div>

          <div className="space-y-1.5 rounded-md border border-border/60 bg-card/40 p-3">
            <div className="flex items-center gap-1.5 font-medium text-foreground">
              <CheckCircle2 className="size-3.5 text-status-success" />
              {t(
                'settings.secretsVault.shieldWhenOffTitle',
                'What stays protected even when disabled'
              )}
            </div>
            <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
              <li>
                {t(
                  'settings.secretsVault.offApiKeys',
                  'API keys (orca http --key, orca keys run): stay encrypted in the OS keychain; agents never see raw values and responses are scrubbed.'
                )}
              </li>
              <li>
                {t(
                  'settings.secretsVault.offSealedSecrets',
                  'Sealed secrets (orca secrets run): omitted from agent process.env. Once you remove the plaintext .env file from disk, agents cannot read them.'
                )}
              </li>
              <li>
                {t(
                  'settings.secretsVault.offCliVault',
                  'CLI Vault (orca cli run): credentials decrypt only in RAM per command, exfiltration commands are blocked, mutations ask for approval, and output is scrubbed.'
                )}
              </li>
            </ul>
            <p className="pt-1 text-2xs text-muted-foreground">
              {t(
                'settings.secretsVault.offOnlyDiff',
                'With the shield off, the only thing you give up is kernel-level hiding of plaintext credential files you chose to leave on disk (such as ~/.aws, ~/.ssh, or an unremoved .env) and /proc isolation.'
              )}
            </p>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
