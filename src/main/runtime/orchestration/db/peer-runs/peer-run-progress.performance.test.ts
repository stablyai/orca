import { expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { createRootDispatch } from '../root-dispatch-test-fixture'

it.each([10, 100])(
  'keeps one pending snapshot through %i progress updates and retires it on ack',
  (count) => {
    const db = new OrchestrationDb(':memory:')
    const conversationId = 'peerconv_progress'
    try {
      const { run_id: runId } = db.admitPeerRun({
        peerFingerprint: 'home',
        peerRun: { runId: 'run_home', conversationId, label: 'Home' }
      })
      const { id: taskId } = db.createTask({ runId, spec: 'Build' })
      const { id: dispatchId } = createRootDispatch(db, taskId, 'term_worker')
      const pending = () => db.listPendingFederationRelay(conversationId, 'to_home')
      const ack = (throughSequence: number) =>
        db.acknowledgeFederationRelay({
          dispatchId: conversationId,
          direction: 'to_home',
          throughSequence
        })

      for (let i = 0; i < 128; i += 1) {
        db.insertMessage({
          from: 'term_worker',
          to: `run:${runId}`,
          runId,
          subject: `Old mail ${i}`,
          type: 'status'
        })
      }
      const history = db.db
        .prepare('SELECT max(sequence) AS last FROM federation_relay_items WHERE dispatch_id = ?')
        .get(conversationId)
      ack(Number(history?.last))
      expect(pending()).toEqual([])
      db.db.exec(`
      CREATE TEMP TABLE ack_writes (count INTEGER NOT NULL);
      INSERT INTO ack_writes VALUES (0);
      CREATE TEMP TRIGGER count_relay_acks AFTER UPDATE OF acked_at ON main.federation_relay_items
      WHEN NEW.acked_at IS NOT NULL
      BEGIN UPDATE ack_writes SET count = count + 1; END;
    `)

      db.recordWorkerProgress({ dispatchId, note: 'First note' })
      const inFlight = pending()[0]!.sequence
      const question = db.insertMessage({
        from: 'term_worker',
        to: `run:${runId}`,
        runId,
        senderDispatchId: dispatchId,
        subject: 'Keep the flag?',
        type: 'question'
      })
      for (let i = 0; i < count; i += 1) {
        db.recordWorkerProgress({ dispatchId, note: `Step ${i}` })
      }

      // The older snapshot was already pulled. Its ACK must leave the newer one and the question.
      ack(inFlight)
      const [queuedQuestion, latest] = pending()
      expect(pending()).toHaveLength(2)
      expect(queuedQuestion?.message_id).toBe(question.id)
      expect(JSON.parse(latest!.payload)).toMatchObject({ progress: { note: `Step ${count - 1}` } })
      ack(latest!.sequence)
      expect(pending()).toEqual([])
      expect(db.db.prepare('SELECT count FROM ack_writes').get()).toEqual({ count: 1 })
      expect(db.getFederationRelayItem(conversationId, 'to_home', latest!.sequence)).toBeUndefined()
      expect(
        db.getFederationRelayItem(conversationId, 'to_home', queuedQuestion!.sequence)
      ).toMatchObject({ message_id: question.id, acked_at: expect.any(String) })
    } finally {
      db.close()
    }
  }
)
