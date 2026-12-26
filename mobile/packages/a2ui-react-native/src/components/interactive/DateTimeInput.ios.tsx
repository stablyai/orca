import { DateTimeInputApi } from "@a2ui/web_core/v0_9/basic_catalog";
import { DatePicker, Host } from "@expo/ui/swift-ui";
import { datePickerStyle } from "@expo/ui/swift-ui/modifiers";
import React from "react";
import { Text, useColorScheme, View } from "react-native";

import { createReactComponent } from "../../adapter";

function parseDate(value: unknown): Date {
  if (typeof value === "string" && value.length > 0) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }

  return new Date();
}

function parseRangeDate(value: unknown): Date | undefined {
  if (typeof value !== "string" || value.length === 0) {
    return undefined;
  }

  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

export const DateTimeInput = createReactComponent(DateTimeInputApi, ({ props }) => {
  const colorScheme = useColorScheme();
  const selection = parseDate(props.value);
  const enableDate = props.enableDate !== false;
  const enableTime = props.enableTime === true;
  const validationMessage = props.validationErrors?.[0];
  const displayedComponents = [
    ...(enableDate ? (["date"] as const) : []),
    ...(enableTime ? (["hourAndMinute"] as const) : []),
  ];

  const handleDateChange = (date: Date) => {
    props.setValue(date.toISOString());
  };

  return (
    <View className="m-a2ui-leaf w-full gap-1">
      <Host
        colorScheme={colorScheme === "dark" ? "dark" : "light"}
        matchContents={{ vertical: true }}
        style={{ width: "100%" }}
      >
        <DatePicker
          title={props.label}
          selection={selection}
          displayedComponents={displayedComponents.length > 0 ? displayedComponents : ["date"]}
          range={{
            start: parseRangeDate(props.min),
            end: parseRangeDate(props.max),
          }}
          onDateChange={handleDateChange}
          modifiers={[datePickerStyle("compact")]}
        />
      </Host>
      {validationMessage ? (
        <Text className="text-xs text-a2ui-danger dark:text-a2ui-dark-danger">
          {validationMessage}
        </Text>
      ) : null}
    </View>
  );
});
