import { expect, it } from 'vitest'
import { parseBalance } from './balance-request'
import { sample } from './balance-service-fixture'

it.each([
  [36, 6.5, 42.5],
  [-5, 10, 10],
  [-5, 0, 0],
  [0.004, 0, 0.004],
  [10.004, 1.004, 11.008]
])('preserves %s cash and %s voucher', (cash, voucher, total) => {
  expect(parseBalance(sample(cash, voucher, total))).toEqual({
    currencyCode: 'CNY',
    total,
    granted: voucher,
    toppedUp: cash
  })
})
it('rejects invalid business status, negative voucher, invalid cash debt total and non-numbers', () => {
  for (const entry of [
    null,
    {},
    sample(10, -1, 9),
    sample(-5, 10, 5),
    sample(0, 0, -1),
    sample(Number.NaN),
    sample(Infinity),
    { ...sample(), code: 1 },
    { ...sample(), status: false },
    { ...sample(), data: { ...sample().data, cash_balance: '1' } },
    { ...sample(), data: {} }
  ]) {
    expect(parseBalance(entry)).toBeNull()
  }
})
