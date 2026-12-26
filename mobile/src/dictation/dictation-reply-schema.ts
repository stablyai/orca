import * as z from 'zod'
import type { RuntimeSpeechModelSummary } from '../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import {
  hostUnionArms,
  salvagedOptional,
  salvagingArray
} from '../../../src/shared/validation/zod-salvage'
import { normalizeDictationTerms } from '../../../src/shared/speech/dictation/dictation-dictionary'

export const SPEECH_MODEL_PROVIDERS = hostUnionArms<RuntimeSpeechModelSummary['provider']>({
  local: true,
  openai: true
})
export const SPEECH_MODEL_STATUSES = hostUnionArms<RuntimeSpeechModelSummary['status']>({
  ready: true,
  'not-downloaded': true,
  downloading: true,
  extracting: true,
  error: true
})

// Require id because download/delete/select send it back to the host; drop unaddressable rows.
// Unknown provider/status arms degrade to absent under consumers’ equality guards; label/size/progress also have fallbacks, while recommended uses truthiness.
const speechModelSchema = z.looseObject({
  id: z.string(),
  label: salvagedOptional('label', z.string()),
  provider: salvagedOptional('provider', z.enum(SPEECH_MODEL_PROVIDERS)),
  status: salvagedOptional('status', z.enum(SPEECH_MODEL_STATUSES)),
  sizeBytes: salvagedOptional('sizeBytes', z.number().nullable()),
  progress: salvagedOptional('progress', z.number().nullable()),
  restoring: salvagedOptional('restoring', z.boolean()),
  recommended: z.unknown().optional()
})

// Require models because the sheet calls some/map unguarded; list, delete and config-write replies all replace the displayed setup.
// Preserve unknown dictationMode strings and absent mode: consumers compare toggle/hold. enabled and selectedModelId have guarded fallbacks.
export const dictationSetupSchema = z.looseObject({
  enabled: salvagedOptional('enabled', z.boolean()),
  selectedModelId: salvagedOptional('selectedModelId', z.string()),
  dictationMode: salvagedOptional('dictationMode', z.string()),
  // Absent from older hosts, which have no Auto mode; the phone then offers only Toggle and Hold.
  dictationHoldToRecord: salvagedOptional('dictationHoldToRecord', z.boolean()),
  // Absent from older hosts, which remove no fillers either; the phone then keeps them on, the host default.
  removeFillerWords: salvagedOptional('removeFillerWords', z.boolean()),
  // Absent from older hosts, which stop after a minute; the shared reader maps absent and unknown to that.
  stopAfterSilenceSeconds: salvagedOptional('stopAfterSilenceSeconds', z.number().nullable()),
  // Absent from older hosts, which can't change these from a phone; the screen then hides them.
  dictationLanguage: salvagedOptional('dictationLanguage', z.string()),
  dictationLanguages: salvagedOptional(
    'dictationLanguages',
    z.array(z.object({ code: z.string(), name: z.string() }))
  ),
  deepgram: salvagedOptional(
    'deepgram',
    z.object({ smartFormat: z.boolean(), profanityFilter: z.boolean() })
  ),
  // Absent from older hosts, which spell nothing; malformed entries are dropped.
  dictationTerms: salvagedOptional(
    'dictationTerms',
    z.unknown().transform(normalizeDictationTerms)
  ),
  models: salvagingArray(speechModelSchema)
})

export type MobileSpeechSetupReply = z.output<typeof dictationSetupSchema>
export type MobileSpeechModelReply = MobileSpeechSetupReply['models'][number]

// Download/start/chunk/cancel consumers read only acceptance, so require no reply members.
// Finish stays unchecked: use-mobile-dictation reads the guarded transcript only after its staleness check; schema failure before that check would report superseded work.
export const dictationUnreadReplySchema = z.unknown()
