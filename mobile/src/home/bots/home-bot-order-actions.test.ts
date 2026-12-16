import { Alert, type AlertButton } from 'react-native'
import { expect, it, vi } from 'vitest'
import { retryHomeBotOrderAction } from './home-bot-order-actions'

vi.mock('react-native', () => ({ Alert: { alert: vi.fn() } }))

it('surfaces a retryable failure without changing the saved order', async () => {
  const saved = vi.spyOn(Alert, 'alert').mockImplementation(() => {})
  const action = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  const t = (_key: string, fallback: string) => fallback

  await expect(retryHomeBotOrderAction(action, t)).resolves.toBe(false)
  expect(action).toHaveBeenCalledTimes(1)
  expect(saved).toHaveBeenCalledWith(
    'Couldn’t save bot order',
    'Your pins and order weren’t saved. Try again.',
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Retry', onPress: expect.any(Function) }
    ]
  )
  const buttons: AlertButton[] | undefined = saved.mock.calls[0]?.[2]
  buttons?.[1]?.onPress?.()
  await vi.waitFor(() => expect(action).toHaveBeenCalledTimes(2))
  expect(saved).toHaveBeenCalledTimes(1)
})
