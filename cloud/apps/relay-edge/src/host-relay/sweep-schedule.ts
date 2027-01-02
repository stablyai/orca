// When the object's daily sweep is due.
const SWEEP_AT_KEY = 'sweepAt'

export class SweepSchedule {
  // undefined: not read yet; null: none stored.
  private cached: number | null | undefined = undefined

  constructor(private readonly storage: DurableObjectStorage) {}

  async read(): Promise<number | undefined> {
    if (this.cached === undefined) {
      this.cached = (await this.storage.get<number>(SWEEP_AT_KEY)) ?? null
    }
    return this.cached ?? undefined
  }

  async save(at: number): Promise<void> {
    try {
      await this.storage.put(SWEEP_AT_KEY, at)
      this.cached = at
    } catch (error) {
      this.cached = undefined
      throw error
    }
  }

  forget(): void {
    this.cached = undefined
  }
}
