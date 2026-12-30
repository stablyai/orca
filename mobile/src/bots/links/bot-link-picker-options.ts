import type { BotLinkMatch } from '../../../../src/shared/bots/links/bot-link-resolution'
import type { PickerOption } from '../../components/sheets/PickerModal'
import type { HostProfile } from '../../host-catalog/host-profile'
import { hostPickerOptions } from '../../host-catalog/selection/use-connected-host-picker'
import type { Translate } from '../../i18n/mobile-i18n'
import type { BotLinkComputerAnswer } from './bot-link-host-reads'

/** A row for each computer that has the linked bot. */
export function botLinkPickerOptions(
  t: Translate,
  choices: readonly Pick<BotLinkMatch, 'hostId'>[],
  computers: ReadonlyMap<string, Pick<BotLinkComputerAnswer, 'pairedHostId' | 'serverLabel'>>,
  hostsById: ReadonlyMap<string, HostProfile>
): PickerOption<string>[] {
  const matches = choices.flatMap(({ hostId }) => {
    const computer = computers.get(hostId)
    const paired = computer && hostsById.get(computer.pairedHostId)
    return paired ? [{ hostId, serverLabel: computer.serverLabel, paired }] : []
  })
  // All at once, as only together do two with the same words get told apart.
  const own = new Set(matches.flatMap((match) => (match.serverLabel ? [] : [match.paired])))
  const ownRows = new Map(hostPickerOptions(t, [...own]).map((row) => [row.value, row]))
  return matches.map(({ hostId, serverLabel, paired }) => ({
    // A relayed server says which paired computer reaches it.
    ...(serverLabel
      ? { label: serverLabel, subtitle: paired.name }
      : (ownRows.get(paired.id) ?? { label: paired.name })),
    value: hostId
  }))
}
