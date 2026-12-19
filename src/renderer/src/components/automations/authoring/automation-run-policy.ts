import type {
  Automation,
  AutomationCreateInput,
  AutomationUpdateInput
} from '../../../../../shared/automations/automation-definition'
import type { AutomationDraft } from './AutomationEditorDialog'

type RunPolicyKey = 'missedRunGraceMinutes' | 'runsOn'

/** The missed-run grace and Runs on the user changed (`edited`), and the ones a new automation or
 *  a move to another host starts from (`base`: the current automation's). */
export function runPolicy(
  draft: Pick<AutomationDraft, 'runsOn'>,
  edited: (key: RunPolicyKey) => boolean,
  missedRunGraceMinutes: number,
  current: Pick<Automation, RunPolicyKey> | null | undefined
): {
  edited: Pick<AutomationUpdateInput, RunPolicyKey>
  base: Pick<AutomationCreateInput, RunPolicyKey>
} {
  const runsOn = current ? current.runsOn : draft.runsOn
  return {
    edited: {
      ...(edited('missedRunGraceMinutes') ? { missedRunGraceMinutes } : {}),
      // null clears a saved choice; a new automation without one sends nothing.
      ...(edited('runsOn') && (draft.runsOn || current?.runsOn)
        ? { runsOn: draft.runsOn ?? null }
        : {})
    },
    base: {
      missedRunGraceMinutes: current ? current.missedRunGraceMinutes : missedRunGraceMinutes,
      ...(runsOn ? { runsOn } : {})
    }
  }
}
