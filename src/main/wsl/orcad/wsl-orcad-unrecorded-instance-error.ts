import {
  wslHostUnrecordedServerText,
  type WslHostCodedText
} from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import type { WslHostFailedStep } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-reason'
import { noteWslHostFailedStep } from '../host-lifecycle/wsl-host-failure-note'

const UNRECORDED_ORCAD_CODE = 'wsl_orcad_unrecorded_instance_unverifiable'

export type WslOrcadAdoptionStep = Extract<WslHostFailedStep, `adopt_${string}`>

const PASSING_STEPS: ReadonlySet<WslOrcadAdoptionStep> = new Set([
  'adopt_record_changed',
  'adopt_pending',
  'adopt_server_changed',
  'adopt_locked'
])

export class WslOrcadUnrecordedInstanceError extends Error {
  readonly code = UNRECORDED_ORCAD_CODE
  readonly coded: WslHostCodedText
  constructor(distro: string, step: WslOrcadAdoptionStep, detail: string) {
    const coded = wslHostUnrecordedServerText(distro, PASSING_STEPS.has(step))
    super(coded.text)
    this.name = 'WslOrcadUnrecordedInstanceError'
    this.coded = coded
    noteWslHostFailedStep(this, step)
    console.warn(`[wsl-orcad] ${distro}: ${detail}`)
  }
}
