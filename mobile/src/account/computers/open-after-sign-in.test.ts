import { beforeEach, expect, it, vi } from 'vitest'
import { opensAfterSignIn } from './open-after-sign-in'

type Computers = { connecting: boolean; list: object | null; problem: null }
type Phone = {
  key: string | null
  computers: Computers
  ears: Set<() => void>
  subscribe: (ear: () => void) => () => void
}
const phone = vi.hoisted((): Phone => {
  const ears = new Set<() => void>()
  return {
    key: null,
    computers: { connecting: false, list: null, problem: null },
    ears,
    subscribe: (ear) => (ears.add(ear), () => void ears.delete(ear))
  }
})
vi.mock('../sign-in-service-url', () => ({ computersServiceUrl: 'https://computers.example.com' }))
vi.mock('../../host-catalog/host-store', () => ({ loadHostCatalog: async () => [] }))
vi.mock('../phone-account', () => ({
  phoneAccount: { signInKey: () => phone.key, getState: () => ({}), subscribe: phone.subscribe }
}))
vi.mock('./phone-computers', () => ({
  phoneComputers: { getState: () => phone.computers, subscribe: phone.subscribe }
}))

const NOTHING = { connecting: false, list: null, problem: null }
function now(key: string | null, computers: Computers) {
  phone.key = key
  phone.computers = computers
  phone.ears.forEach((ear) => ear())
}
/** What was tapped, once it waits. */
async function tap() {
  const end: { opens?: boolean } = {}
  void opensAfterSignIn().then((opens) => (end.opens = opens))
  await vi.waitFor(() => expect(phone.ears.size).toBe(1))
  return end
}

beforeEach(() => {
  phone.ears.clear()
  now(null, NOTHING)
})

it('opens once the person has signed in and the phone has tried to connect', async () => {
  const end = await tap()
  now('anna', NOTHING)
  now('anna', { ...NOTHING, connecting: true, list: {} })
  await Promise.resolve()
  expect(end.opens).toBeUndefined()
  now('anna', { ...NOTHING, list: {} })
  await vi.waitFor(() => expect(end.opens).toBe(true))
})

it('never opens in an account that took over from the one that signed in', async () => {
  const end = await tap()
  now('anna', { ...NOTHING, connecting: true })
  now(null, NOTHING)
  now('ben', { ...NOTHING, list: {} })
  await vi.waitFor(() => expect(end.opens).toBe(false))
})
