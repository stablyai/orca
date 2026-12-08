export type BotRequestCommandOrigin = { fromLocalCommand?: true }

export function commandOriginLine(record: BotRequestCommandOrigin): Record<string, string> {
  return record.fromLocalCommand
    ? {
        sentBy:
          'A local command or process without an identified Orca session supplied its own sender name. Orca cannot verify who typed it; it may be automated.'
      }
    : {}
}
