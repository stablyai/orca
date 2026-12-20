import type { Actor, Id, Queryable } from '../contracts'

/** Central refuses an unsigned event from a member's login, so the engine's own signs as that member. */
export async function signedAuthor(central: Queryable, author: Actor): Promise<Actor> {
  if (author.memberId) {
    return author
  }
  const [login] = await central.query<{ id: Id | null }>('SELECT quibo_current_member() AS id')
  return { ...author, memberId: login.id }
}
