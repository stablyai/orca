/** The move can't go on as things are, in one sentence for its owner; anything else thrown (a lost
 *  connection, a restart) is worth another try. */
export class BotMoveRefusal extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BotMoveRefusal'
  }
}
