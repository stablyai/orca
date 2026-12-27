import { SHARE_BY_BOT } from '#shared/bots/sharing/bot-share-rpc-methods'
// `bots.googleSetup.importHostKey`: the owner's Import file for an agent on this host, from another
// computer. The key its Orca browser saved here is imported here, or listed for the owner to pick;
// older clients never call it.
import { GoogleSetupImportHostKey } from '#shared/rpc-contract/google-setup-params'
import { importGoogleSetupKeySavedHere } from '../../../../../google/google-setup-saved-key'
import { isAgentRpcCaller } from '../../../callers/rpc-caller-identity'
import { defineMethod, InvalidArgumentError } from '../../../core'
import { answerGoogleSetupCard, whose } from './google-setup'
import { withBlocker } from './blocker'
import { requireGoogleSetupRun } from './write-checks'
import { googleSetupRuns } from '../../../../../google/google-setup-runs'
import { requireGoogleReadOnlyClient } from '../../../google-readonly-client'

export const GOOGLE_SETUP_SAVED_KEY_METHODS = [
  defineMethod({
    name: 'bots.googleSetup.importHostKey',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GoogleSetupImportHostKey,
    handler: async ({ botId, file, runId }, context) => {
      if (isAgentRpcCaller(context.caller)) {
        throw new InvalidArgumentError('Only your owner imports the key, in Orca.')
      }
      const { actor } = whose({ botId }, context)
      const expected = await requireGoogleSetupRun(context, botId, runId)
      requireGoogleReadOnlyClient(context, googleSetupRuns().get(botId))
      const bot = context.runtime.bots.list().find((entry) => entry.id === botId)
      const imported = bot
        ? await importGoogleSetupKeySavedHere(
            bot,
            expected,
            () =>
              answerGoogleSetupCard(
                context.runtime,
                botId,
                'owner',
                'step',
                ['done', 'client'],
                expected
              ),
            file
          )
        : { found: false as const, candidates: [] }
      return { ...imported, ...(await withBlocker(context, botId, actor)) }
    }
  })
]
