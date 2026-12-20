-- A local copy only pulls these, so a change made there would be silently lost.
CREATE TRIGGER workflows_central_only BEFORE INSERT OR UPDATE OR DELETE ON workflows
  FOR EACH ROW WHEN (is_local_write()) EXECUTE FUNCTION refuse_local_change();
