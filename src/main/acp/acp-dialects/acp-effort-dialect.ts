import type { SessionConfigSelectOption } from '../generated/acp-protocol.generated'
import type { AcpAdvertisedEfforts } from './acp-dialect'

/** Effort hooks for agents that advertise effort outside the `thought_level` category. */
export type AcpEffortDialect = {
  /** Efforts a model select's own choice advertises, for models the session isn't running. */
  modelChoiceEfforts?(choice: SessionConfigSelectOption): AcpAdvertisedEfforts | undefined
  /** This agent's effort parameter, for releases that don't give it the `thought_level` category. */
  effortConfigId?: string
}
