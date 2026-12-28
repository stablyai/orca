import { expect, it } from 'vitest'
import { typedPluginLogin } from './plugin-typed-login'

// Without its spaces it is another password, and nobody could ever sign in with it.
it('sends a password as it was typed', () => {
  const fields = [
    { key: 'server', title: 'Server' },
    { key: 'password', title: 'Password', secret: true }
  ]
  const typed = { server: ' chat.example.com ', password: ' open sesame ' }
  expect(typedPluginLogin(fields, typed)).toEqual({
    server: 'chat.example.com',
    password: ' open sesame '
  })
})
