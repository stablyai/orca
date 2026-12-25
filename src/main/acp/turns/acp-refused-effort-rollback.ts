import type { AcpStructuredSession } from '../session/acp-structured-session-contract'

type OptionSetter = (
  key: 'interactionMode' | 'model' | 'thinking' | 'effort' | 'fastMode',
  value: string
) => Promise<unknown>

/** Puts back the model and effort a send switched away from before refusing its effort. */
export function refusedEffortRollback(
  session: Pick<AcpStructuredSession, 'options'>,
  requestedEffort: string | undefined,
  setOption: OptionSetter,
  checksEffortAtSend: boolean
): (() => Promise<unknown>) | undefined {
  if (!checksEffortAtSend || !requestedEffort) {
    return undefined
  }
  const previous = session.options.read().current
  return () =>
    !previous.model || session.options.read().current.model === previous.model
      ? Promise.resolve()
      : setOption('model', previous.model)
          .then(() =>
            previous.effort !== undefined &&
            session.options.read().current.effort !== previous.effort
              ? setOption('effort', previous.effort)
              : undefined
          )
          .catch(() => undefined)
}
