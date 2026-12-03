import type Database from '../../../sqlite/sync-database'
import { PipelineFixtureReports } from './pipeline-fixture-reports'
import { PipelineResourceJournal } from './pipeline-resource-journal'

// Registered on the existing pipeline SQLite worker.
export class PipelineResourceComponent {
  readonly journal: PipelineResourceJournal
  readonly reports: PipelineFixtureReports

  constructor(db: Database.Database) {
    this.journal = new PipelineResourceJournal(db)
    this.reports = new PipelineFixtureReports(this.journal)
  }
}
