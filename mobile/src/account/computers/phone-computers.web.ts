import type { PhoneComputers, PhoneComputersState } from './phone-computers'

const SWITCHED_OFF: PhoneComputersState = {
  list: null,
  known: null,
  problem: 'off',
  connecting: false
}

/** The phone reads the account's computers and gives a page only those a person sees. */
export const phoneComputers: PhoneComputers = {
  getState: () => SWITCHED_OFF,
  subscribe: () => () => {},
  refresh: async () => {},
  open: async () => ({ status: 'failed' }),
  connectByItself: () => () => {},
  start: () => () => {}
}
