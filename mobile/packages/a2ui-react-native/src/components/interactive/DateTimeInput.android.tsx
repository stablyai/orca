import { DateTimeInputApi } from "@a2ui/web_core/v0_9/basic_catalog";
import { DateTimePicker, Host, Text as ComposeText } from "@expo/ui/jetpack-compose";
import { fillMaxWidth, paddingAll } from "@expo/ui/jetpack-compose/modifiers";
import React from "react";
import { useColorScheme } from "react-native";

import { createReactComponent } from "../../adapter";

function normalizeInitialDate(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0) {
    return null;
  }

  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function parseRangeDate(value: unknown): Date | undefined {
  if (typeof value !== "string" || value.length === 0) {
    return undefined;
  }

  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function displayedComponents(enableDate: boolean, enableTime: boolean): "date" | "hourAndMinute" | "dateAndTime" {
  if (enableDate && enableTime) {
    return "dateAndTime";
  }
  if (enableTime) {
    return "hourAndMinute";
  }
  return "date";
}

export const DateTimeInput = createReactComponent(DateTimeInputApi, ({ props }) => {
  const colorScheme = useColorScheme();
  const enableDate = props.enableDate !== false;
  const enableTime = props.enableTime === true;
  const validationMessage = props.validationErrors?.[0];

  const handleDateSelected = (date: Date) => {
    props.setValue(date.toISOString());
  };

  return (
    <Host
      colorScheme={colorScheme === "dark" ? "dark" : "light"}
      matchContents={{ vertical: true }}
      style={{ width: "100%" }}
    >
      {props.label ? (
        <ComposeText style={{ fontSize: 14, fontWeight: "600" }}>{props.label}</ComposeText>
      ) : null}
      <DateTimePicker
        initialDate={normalizeInitialDate(props.value)}
        onDateSelected={handleDateSelected}
        displayedComponents={displayedComponents(enableDate, enableTime)}
        variant="picker"
        showVariantToggle={false}
        selectableDates={{
          start: parseRangeDate(props.min),
          end: parseRangeDate(props.max),
        }}
        modifiers={[fillMaxWidth(), paddingAll(4)]}
      />
      {validationMessage ? (
        <ComposeText color="#dc2626" style={{ fontSize: 12 }}>
          {validationMessage}
        </ComposeText>
      ) : null}
    </Host>
  );
});
