import { translate } from '../../i18n/mobile-i18n'

/** The reply was lost and the host cannot say, so the commit may have landed; it is no hook refusal to fix. */
export class UnconfirmedCommitError extends Error {
  constructor() {
    super(
      translate(
        'sourceControl.commitRunners.unconfirmed',
        'Not confirmed. Check the commits before committing again.'
      )
    )
  }
}
