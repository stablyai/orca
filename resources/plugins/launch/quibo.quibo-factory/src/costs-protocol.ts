export type CostRow = {
  key: string
  input: number
  output: number
  cached: number
  total: number
  costUsd: number
  costEur: number
  unpriced: number
}

export type CostGroup = 'byAccount' | 'byTicket' | 'byDay'

export type Costs = Record<CostGroup, CostRow[]> & {
  days: number
  eurPerUsd: number
  failed: number
  ticketError: string | null
  sample: boolean
}
